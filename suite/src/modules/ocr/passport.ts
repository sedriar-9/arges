/**
 * Passport reading for SmartCopy and DocReady (spec §4.5). Runs the bundled
 * OCR engine (Tesseract.js + MRZ model, adapted from IVAC Autofiller Pro v4.8)
 * entirely on this computer, then maps its result to client fields with a
 * review status per field. Nothing is uploaded.
 */
import { parseDate } from '../sheetflow/dates';
import type { Target } from '../fill/match';
import type { PassportRead } from './engine/ocr';

export type ExtractStatus = 'verified' | 'read' | 'review' | 'missing';

export interface CustomDef {
  key: string;
  label: string;
  type: 'text' | 'date';
}

export interface ExtractedValue {
  target: Target;
  label: string;
  /** Normalized value (ISO for dates). Empty when missing. */
  value: string;
  /** Exactly what the reader produced. */
  raw: string;
  status: ExtractStatus;
  reason?: string;
  kind: 'text' | 'date';
  custom?: CustomDef;
}

export class OcrCancelled extends Error {
  constructor() {
    super('Reading was cancelled.');
    this.name = 'OcrCancelled';
  }
}

let engine: Promise<typeof import('./engine/ocr')> | null = null;
const loadEngine = () => (engine ??= import('./engine/ocr'));

/**
 * Reads one passport image or PDF. Cancelling stops the OCR workers, which
 * frees their memory; the next read starts them again.
 */
export async function readPassportFile(
  file: File,
  opts: { onStatus?: (s: string) => void; onProgress?: (f: number) => void; signal?: AbortSignal } = {},
): Promise<PassportRead | null> {
  const ocr = await loadEngine();
  const { loadPdfJs } = await import('../docready/images');
  const pdfjs = await loadPdfJs();
  if (opts.signal?.aborted) throw new OcrCancelled();
  const onAbort = () => void ocr.terminateOCR();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const result = await ocr.readPassport(file, {
      getDocument: (src) => pdfjs.getDocument({ ...src, isEvalSupported: false }),
      onStatus: opts.onStatus,
      onProgress: opts.onProgress,
    });
    if (opts.signal?.aborted) throw new OcrCancelled();
    return result;
  } catch (e) {
    if (opts.signal?.aborted) throw new OcrCancelled();
    throw e;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

export async function stopOcr(): Promise<void> {
  if (engine) await (await engine).terminateOCR();
}

const toIso = (dmy: string | undefined) => (dmy ? (parseDate(dmy, 'DMY') ?? '') : '');

const CUSTOM: Record<string, CustomDef> = {
  sex: { key: 'sex', label: 'Sex', type: 'text' },
  passDate: { key: 'passportIssueDate', label: 'Passport issue date', type: 'date' },
  passPlace: { key: 'passportIssuePlace', label: 'Passport place of issue', type: 'text' },
  pobTown: { key: 'placeOfBirth', label: 'Place of birth', type: 'text' },
  fthrname: { key: 'fatherName', label: "Father's name", type: 'text' },
  mother_name: { key: 'motherName', label: "Mother's name", type: 'text' },
  spouse_name: { key: 'spouseName', label: "Spouse's name", type: 'text' },
  citizenId: { key: 'nationalId', label: 'National ID number', type: 'text' },
  pincode: { key: 'postcode', label: 'Postcode', type: 'text' },
};

/**
 * Maps an engine result to client fields. Status:
 *  - verified: protected by an MRZ check digit that agreed, with no repair;
 *  - read: read from the printed page with nothing flagged;
 *  - review: the engine flagged a doubt, the check digit failed or needed a repair;
 *  - missing: not found.
 */
export function toExtraction(r: PassportRead): ExtractedValue[] {
  const reviewOf = (k: string) => r.review?.find((x) => x.key === k)?.reason;
  const out: ExtractedValue[] = [];
  const checked = (engineKey: 'passNo' | 'dob' | 'passExpire'): { status: ExtractStatus; reason?: string } => {
    if (r.unverified.includes(engineKey)) return { status: 'review', reason: 'The passport’s check digit did not agree with this value. Compare it with the passport.' };
    if (r.corrected.includes(engineKey)) return { status: 'review', reason: 'This value needed an OCR repair to pass its check digit. Compare it with the passport.' };
    if (r.fields[engineKey]) return { status: 'verified' };
    return { status: 'review', reason: reviewOf(engineKey) ?? 'Not confirmed by a check digit.' };
  };
  const add = (v: Omit<ExtractedValue, 'status'> & { status?: ExtractStatus }) => {
    const status: ExtractStatus = !v.value ? 'missing' : (v.status ?? 'read');
    out.push({ ...v, status, ...(status === 'missing' ? { reason: v.reason ?? 'Not found on the document.' } : {}) });
  };

  // Names: the MRZ gives the split explicitly; never re-split here.
  const nameStatus = (k: 'surname' | 'givenName') => {
    const why = reviewOf(k);
    return why ? { status: 'review' as const, reason: why } : { status: (r.namesConfirmed || r.source === 'text' ? 'verified' : 'read') as ExtractStatus };
  };
  add({ target: 'familyName', label: 'Family name', value: r.surname, raw: r.surname, kind: 'text', ...nameStatus('surname') });
  add({ target: 'givenName', label: 'Given name', value: r.givenName, raw: r.givenName, kind: 'text', ...nameStatus('givenName') });
  const full = [r.givenName, r.surname].filter(Boolean).join(' ');
  add({ target: 'fullName', label: 'Full name', value: full, raw: full, kind: 'text', status: 'review', reason: 'Built as given name + family name from the passport. Check the order your forms need.' });

  add({ target: 'passportNumber', label: 'Passport number', value: r.passNo, raw: r.passNo, kind: 'text', ...checked('passNo') });
  add({ target: 'birthDate', label: 'Date of birth', value: toIso(r.dob), raw: r.dob, kind: 'date', ...checked('dob') });
  add({ target: 'passportExpiry', label: 'Passport expiry', value: toIso(r.passExpire), raw: r.passExpire, kind: 'date', ...checked('passExpire') });
  add({ target: 'nationality', label: 'Nationality', value: r.nationality, raw: r.nationality, kind: 'text', status: 'review', reason: 'This is the 3-letter code from the passport (for example BGD). Change it to the wording your forms use.' });
  add({ target: 'custom:sex', label: 'Sex', value: r.gender, raw: r.gender, kind: 'text', custom: CUSTOM.sex, status: 'read' });

  // Printed-page fields (the engine is tuned for Bangladeshi passports).
  const printed = (engineKey: keyof typeof CUSTOM | 'pres_add1' | 'mobile', target: Target, label: string, kind: 'text' | 'date', custom?: CustomDef) => {
    const raw = String((r as unknown as Record<string, unknown>)[engineKey] ?? '').trim();
    const value = kind === 'date' ? toIso(raw) : raw;
    const why = reviewOf(engineKey);
    if (raw && kind === 'date' && !value) {
      add({ target, label, value: '', raw, kind, custom, status: 'missing', reason: `Read “${raw}”, which is not a full date.` });
      return;
    }
    add({ target, label, value, raw, kind, custom, ...(why ? { status: 'review' as const, reason: why } : {}) });
  };
  printed('passDate', 'custom:passportIssueDate', 'Passport issue date', 'date', CUSTOM.passDate);
  printed('passPlace', 'custom:passportIssuePlace', 'Passport place of issue', 'text', CUSTOM.passPlace);
  printed('pobTown', 'custom:placeOfBirth', 'Place of birth', 'text', CUSTOM.pobTown);
  printed('fthrname', 'custom:fatherName', "Father's name", 'text', CUSTOM.fthrname);
  printed('mother_name', 'custom:motherName', "Mother's name", 'text', CUSTOM.mother_name);
  printed('spouse_name', 'custom:spouseName', "Spouse's name", 'text', CUSTOM.spouse_name);
  printed('citizenId', 'custom:nationalId', 'National ID number', 'text', CUSTOM.citizenId);
  printed('pres_add1', 'address', 'Address', 'text');
  printed('pincode', 'custom:postcode', 'Postcode', 'text', CUSTOM.pincode);
  printed('mobile', 'phone', 'Phone', 'text');

  // Printed values the engine marked as not found are only informative; drop
  // empty printed rows that have nothing to say so the review list stays short.
  return out.filter((v) => v.status !== 'missing' || ['familyName', 'givenName', 'passportNumber', 'birthDate', 'passportExpiry'].includes(v.target));
}

/** Whether a read is usable at all (a machine-readable zone was found). */
export function hasMrz(r: PassportRead | null): r is PassportRead {
  return !!r && r.ok;
}

/** A row needs a person's explicit OK before it may be saved. */
export const needsReview = (v: ExtractedValue) => v.status === 'review';
