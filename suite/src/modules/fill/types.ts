/** Shapes exchanged between the side panel and the in-page form scanner. */

export type FieldKind = 'text' | 'email' | 'tel' | 'date' | 'number' | 'url' | 'textarea' | 'select';

export interface ScannedField {
  /** Per-scan identifier; the element itself stays inside the page. */
  fid: string;
  kind: FieldKind;
  /** Best human label found (label, aria, placeholder, title). */
  label: string;
  name: string;
  id: string;
  autocomplete: string;
  placeholder: string;
  /** Stable CSS selector used for site templates. */
  selector: string;
  required: boolean;
  /** Whether the field already holds a value (the value itself is not read). */
  hasValue: boolean;
  options?: { value: string; text: string }[];
}

export interface SkippedField {
  label: string;
  reason: 'password' | 'hidden' | 'otp' | 'captcha' | 'payment' | 'file' | 'unsupported' | 'disabled';
}

export interface ScanResult {
  scanId: string;
  url: string;
  origin: string;
  path: string;
  title: string;
  fields: ScannedField[];
  skipped: SkippedField[];
  /** Frames are never scanned; counted so the user knows. */
  frames: number;
}

export interface FillInstruction {
  fid: string;
  value: string;
}

export interface FillOutcome {
  fid: string;
  status: 'filled' | 'failed' | 'missing';
  message?: string;
}

/** Messages the side panel sends to the injected scanner. */
export type PageRequest =
  | { kind: 'arges.scan'; nonce: string }
  | { kind: 'arges.fill'; nonce: string; scanId: string; url: string; fills: FillInstruction[] }
  | { kind: 'arges.read'; nonce: string; scanId: string; url: string; fids: string[] };

export type PageResponse =
  | { ok: true; scan: ScanResult }
  | { ok: true; outcomes: FillOutcome[] }
  | { ok: true; values: Record<string, string> }
  | { ok: false; code: 'STALE' | 'BAD_REQUEST'; message: string };
