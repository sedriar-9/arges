import type { ParsedMRZ } from './mrz';

export interface PassportRead extends ParsedMRZ {
  source?: 'ocr' | 'text';
  rotated?: number;
  /** Printed-page fields (tuned for Bangladeshi passports; may be empty). */
  passDate?: string;
  passPlace?: string;
  pobTown?: string;
  fthrname?: string;
  mother_name?: string;
  spouse_name?: string;
  citizenId?: string;
  pres_add1?: string;
  pincode?: string;
  mobile?: string;
  namesConfirmed?: boolean;
  nidVerified?: boolean;
  notFound?: string[];
  review?: { key: string; reason: string }[];
  printedNotes?: string[];
  /** Plain-text diagnostics, contains the text read. Never stored. */
  _diag?: string;
}

export interface ReadOptions {
  getDocument?: (src: { data: Uint8Array }) => { promise: Promise<unknown> };
  onStatus?: (text: string) => void;
  onProgress?: (fraction: number) => void;
  printedFields?: boolean;
}

export function readPassport(file: File, opts?: ReadOptions): Promise<PassportRead | null>;
export function readMRZFromCanvas(canvas: HTMLCanvasElement, opts?: ReadOptions & { quick?: boolean }): Promise<(ParsedMRZ & { score?: number }) | null>;
export function warmupOCR(): void;
export function terminateOCR(): Promise<void>;
export function parsePrintedFields(text: string, hints?: Record<string, string>): Record<string, string>;
export function snapNameToLexicon(name: string): string;
