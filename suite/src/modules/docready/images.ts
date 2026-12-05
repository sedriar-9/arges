/**
 * Browser-only image work: resize/recompress images and rasterize PDF pages
 * (used for "compress", with an explicit quality warning). Uses canvas.
 */
import type { FileKind } from './files';

export async function decodeImage(bytes: Uint8Array, kind: FileKind): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([bytes as BlobPart], { type: kind === 'png' ? 'image/png' : 'image/jpeg' }));
}

export async function canvasToJpeg(canvas: HTMLCanvasElement | OffscreenCanvas, quality: number): Promise<Uint8Array> {
  const blob =
    'convertToBlob' in canvas
      ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
      : await new Promise<Blob>((res, rej) => (canvas as HTMLCanvasElement).toBlob((b) => (b ? res(b) : rej(new Error('Encoding failed'))), 'image/jpeg', quality));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Scales an image down so its longest side is at most `maxSide`, and saves it as JPEG. */
export async function resizeImage(bytes: Uint8Array, kind: FileKind, maxSide: number, quality = 0.85): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const bmp = await decodeImage(bytes, kind);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return { bytes: await canvasToJpeg(c, quality), width: w, height: h };
}

let pdfjs: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null = null;

/** Loads PDF.js (bundled, legacy build for older Chrome) with its worker from the extension. */
export function loadPdfJs() {
  pdfjs ??= (async () => {
    const lib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const worker = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
    lib.GlobalWorkerOptions.workerSrc = worker;
    return lib;
  })();
  return pdfjs;
}

export async function renderPdfPage(bytes: Uint8Array, pageNo: number, targetWidth: number): Promise<HTMLCanvasElement> {
  const lib = await loadPdfJs();
  const pdf = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  try {
    const page = await pdf.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: targetWidth / base.width });
    const c = document.createElement('canvas');
    c.width = Math.ceil(viewport.width);
    c.height = Math.ceil(viewport.height);
    await page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport }).promise;
    return c;
  } finally {
    await pdf.destroy();
  }
}

/** Renders every page to JPEG at `dpi` (compression by rasterizing; text stops being selectable). */
export async function rasterizePdf(bytes: Uint8Array, dpi: number, quality: number, onPage?: (n: number, of: number) => void): Promise<{ kind: FileKind; bytes: Uint8Array }[]> {
  const lib = await loadPdfJs();
  const pdf = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const out: { kind: FileKind; bytes: Uint8Array }[] = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      onPage?.(i, pdf.numPages);
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: dpi / 72 });
      const c = document.createElement('canvas');
      c.width = Math.ceil(viewport.width);
      c.height = Math.ceil(viewport.height);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, canvasContext: ctx, viewport }).promise;
      out.push({ kind: 'jpeg', bytes: await canvasToJpeg(c, quality) });
      c.width = c.height = 0;
    }
  } finally {
    await pdf.destroy();
  }
  return out;
}

/** Rotates an image by 90/180/270 degrees, keeping PNG as PNG and JPEG as JPEG. */
export async function rotateImage(bytes: Uint8Array, kind: FileKind, by: 90 | 180 | 270): Promise<Uint8Array> {
  const bmp = await decodeImage(bytes, kind);
  const swap = by !== 180;
  const c = document.createElement('canvas');
  c.width = swap ? bmp.height : bmp.width;
  c.height = swap ? bmp.width : bmp.height;
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((by * Math.PI) / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  bmp.close();
  if (kind === 'jpeg') return canvasToJpeg(c, 0.92);
  const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Encoding failed'))), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/** A small preview: first page of a PDF or the image itself, as a data URL. */
export async function previewUrl(bytes: Uint8Array, kind: FileKind, width = 480): Promise<string> {
  if (kind !== 'pdf') return URL.createObjectURL(new Blob([bytes as BlobPart], { type: kind === 'png' ? 'image/png' : 'image/jpeg' }));
  const c = await renderPdfPage(bytes, 1, width);
  return c.toDataURL('image/jpeg', 0.8);
}
