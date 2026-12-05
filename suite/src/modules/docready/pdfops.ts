/**
 * PDF and image operations (spec §4.2) with pdf-lib. Every function returns
 * new bytes; inputs are never changed.
 */
import { PDFDocument, degrees } from 'pdf-lib';
import type { FileKind } from './files';

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false });
}

async function save(doc: PDFDocument): Promise<Uint8Array> {
  doc.setProducer('ARGES Agency Suite');
  doc.setCreator('ARGES Agency Suite');
  return doc.save({ useObjectStreams: true });
}

/** Rotates the given pages (1-based; all when empty) by a multiple of 90°. */
export async function rotatePdf(bytes: Uint8Array, by: 90 | 180 | 270, pages: number[] = []): Promise<Uint8Array> {
  const doc = await load(bytes);
  doc.getPages().forEach((p, i) => {
    if (pages.length && !pages.includes(i + 1)) return;
    p.setRotation(degrees((p.getRotation().angle + by) % 360));
  });
  return save(doc);
}

export interface PdfPart {
  kind: FileKind;
  bytes: Uint8Array;
}

/** Merges PDFs and images, in order, into one PDF. Images become one page each at their own size. */
export async function mergeToPdf(parts: PdfPart[]): Promise<Uint8Array> {
  if (!parts.length) throw new Error('Choose at least one file.');
  const out = await PDFDocument.create();
  for (const part of parts) {
    if (part.kind === 'pdf') {
      const src = await load(part.bytes);
      const copied = await out.copyPages(src, src.getPageIndices());
      copied.forEach((p) => out.addPage(p));
    } else {
      const img = part.kind === 'png' ? await out.embedPng(part.bytes) : await out.embedJpg(part.bytes);
      // 72 dpi points; cap very large photos at A4-ish width so pages stay printable.
      const scale = Math.min(1, 595 / img.width);
      const page = out.addPage([img.width * scale, img.height * scale]);
      page.drawImage(img, { x: 0, y: 0, width: img.width * scale, height: img.height * scale });
    }
  }
  return save(out);
}

/** Parses "1-3, 5" into sorted unique 1-based page numbers within 1..max. */
export function parsePageRanges(text: string, max: number): number[] {
  const out = new Set<number>();
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(part);
    if (!m) throw new Error(`“${part}” is not a page or range.`);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > max || a > b) throw new Error(`Pages must be between 1 and ${max}.`);
    for (let i = a; i <= b; i++) out.add(i);
  }
  if (!out.size) throw new Error('Enter the pages to keep, for example 1-2.');
  return [...out].sort((x, y) => x - y);
}

/** Extracts pages into a new PDF (split). */
export async function extractPages(bytes: Uint8Array, pages: number[]): Promise<Uint8Array> {
  const src = await load(bytes);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, pages.map((p) => p - 1));
  copied.forEach((p) => out.addPage(p));
  return save(out);
}

/** Reorders pages: `order` lists every 1-based page once. */
export async function reorderPages(bytes: Uint8Array, order: number[]): Promise<Uint8Array> {
  const src = await load(bytes);
  const n = src.getPageCount();
  if (order.length !== n || new Set(order).size !== n || order.some((p) => p < 1 || p > n)) throw new Error('List every page exactly once.');
  return extractPages(bytes, order);
}

export async function pageCount(bytes: Uint8Array): Promise<number> {
  return (await load(bytes)).getPageCount();
}
