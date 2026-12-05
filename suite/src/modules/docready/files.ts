/**
 * File intake rules for DocReady (spec §4.2): type from content, not the
 * extension; size and page limits; encrypted and corrupt PDFs rejected
 * individually with a clear reason.
 */
import { PDFDocument } from 'pdf-lib';

export type FileKind = 'pdf' | 'jpeg' | 'png';
export const MIME: Record<FileKind, string> = { pdf: 'application/pdf', jpeg: 'image/jpeg', png: 'image/png' };
export const EXT: Record<FileKind, string> = { pdf: 'pdf', jpeg: 'jpg', png: 'png' };

export const LIMITS = { maxBytes: 25 * 1024 * 1024, maxPages: 300 };

export class FileRejected extends Error {
  constructor(
    public code: 'UNSUPPORTED' | 'TOO_LARGE' | 'ENCRYPTED' | 'CORRUPT' | 'TOO_MANY_PAGES' | 'EMPTY',
    message: string,
  ) {
    super(message);
    this.name = 'FileRejected';
  }
}

export function sniff(bytes: Uint8Array): FileKind | null {
  const b = bytes;
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return 'pdf'; // %PDF-
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  return null;
}

/** PNG/JPEG pixel size from the header, without decoding. */
export function imageSize(bytes: Uint8Array, kind: FileKind): { width: number; height: number } | null {
  if (kind === 'png' && bytes.length >= 24) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (kind === 'jpeg') {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1]!;
      const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
      }
      i += 2 + len;
    }
  }
  return null;
}

export interface Inspected {
  kind: FileKind;
  mime: string;
  size: number;
  pages: number;
  width?: number;
  height?: number;
}

export async function inspectFile(bytes: Uint8Array, limits = LIMITS): Promise<Inspected> {
  if (!bytes.length) throw new FileRejected('EMPTY', 'The file is empty.');
  const kind = sniff(bytes);
  if (!kind) throw new FileRejected('UNSUPPORTED', 'Only PDF, JPEG and PNG files are supported.');
  if (bytes.length > limits.maxBytes) {
    throw new FileRejected('TOO_LARGE', `The file is larger than ${Math.round(limits.maxBytes / 1024 / 1024)} MB.`);
  }
  if (kind !== 'pdf') {
    const dim = imageSize(bytes, kind);
    if (!dim || !dim.width || !dim.height) throw new FileRejected('CORRUPT', 'The image could not be read.');
    return { kind, mime: MIME[kind], size: bytes.length, pages: 1, ...dim };
  }
  let pages: number;
  try {
    const doc: PDFDocument = await PDFDocument.load(bytes, { updateMetadata: false });
    pages = doc.getPageCount();
  } catch (e) {
    const name = e instanceof Error ? e.name + e.message : '';
    if (/encrypt/i.test(name)) throw new FileRejected('ENCRYPTED', 'The PDF is password-protected or encrypted. Remove the protection and add it again.');
    throw new FileRejected('CORRUPT', 'The PDF is damaged and could not be read.');
  }
  if (!pages) throw new FileRejected('CORRUPT', 'The PDF has no pages.');
  if (pages > limits.maxPages) throw new FileRejected('TOO_MANY_PAGES', `The PDF has more than ${limits.maxPages} pages.`);
  return { kind, mime: MIME.pdf, size: bytes.length, pages };
}

/** True when a PDF carries a digital signature (it must not be rewritten). */
export function looksSigned(bytes: Uint8Array): boolean {
  // Signature dictionaries use /Type /Sig with a /ByteRange; scanning the raw bytes is enough to warn.
  const text = new TextDecoder('latin1').decode(bytes.length > 4_000_000 ? bytes.subarray(0, 4_000_000) : bytes);
  return /\/ByteRange\s*\[/.test(text) && /\/Type\s*\/Sig\b/.test(text);
}
