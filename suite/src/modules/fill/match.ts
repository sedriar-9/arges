/**
 * Matching scanned form fields to one client's values, and building the fill
 * preview. Pure functions: they see one client and one scan, nothing else.
 *
 * Rules (spec §4.3):
 *  - deterministic ranking; unknown fields stay untouched;
 *  - dates are only written in a format the page states (placeholder, type=date
 *    or a saved template); otherwise the row needs review;
 *  - names are never split or joined;
 *  - selects fill only when an option matches exactly (after normalizing);
 *  - fields that already hold a value are not selected by default.
 */
import { CANONICAL_FIELDS, type ClientData } from '../../schemas/records';
import { formatIsoDate, type DateFormat } from '../smartcopy/fields';
import { normalizeHeader } from '../sheetflow/mapping';
import { parseDate } from '../sheetflow/dates';
import type { ScanResult, ScannedField } from './types';

/** A canonical client field key, `externalId`, or `custom:<key>`. */
export type Target = string;

export type MatchSource = 'template' | 'autocomplete' | 'name' | 'label' | 'manual' | 'none';

export interface FieldTemplateMapping {
  selector: string;
  /** Label seen when the mapping was saved; used to detect drift. */
  label: string;
  target: Target;
  transform?: DateFormat;
}

export interface FieldTemplate {
  id: string;
  origin: string;
  pathPattern: string;
  version: number;
  mappings: FieldTemplateMapping[];
  verifiedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PreviewRow {
  fid: string;
  field: ScannedField;
  target: Target | null;
  source: MatchSource;
  score: number;
  /** Value that would be written (already transformed); null when there is none. */
  value: string | null;
  transform?: DateFormat;
  /** Why the row needs a person's decision; null when it does not. */
  review: string | null;
  /** Whether the row is ticked for filling. */
  selected: boolean;
  /** Set when a template mapping for this field no longer fits the page. */
  drift?: string;
}

export interface Drift {
  selector: string;
  label: string;
  target: Target;
  problem: 'missing' | 'label-changed';
}

const AUTOCOMPLETE: Record<string, Target> = {
  name: 'fullName',
  'given-name': 'givenName',
  'family-name': 'familyName',
  bday: 'birthDate',
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
  'street-address': 'address',
  'country-name': 'country',
};

/** Synonyms for name/id attributes and labels, normalized like headers. */
const WORDS: Record<string, string[]> = {
  fullName: ['name', 'fullname', 'applicantname', 'studentname', 'candidatename', 'nameaspassport', 'nameasperpassport', 'nameinpassport'],
  givenName: ['firstname', 'givenname', 'givennames', 'forename', 'forenames', 'fname'],
  familyName: ['lastname', 'surname', 'familyname', 'lname'],
  birthDate: ['dob', 'dateofbirth', 'birthdate', 'birthday'],
  nationality: ['nationality', 'citizenship', 'countryofcitizenship'],
  passportNumber: ['passport', 'passportno', 'passportnumber', 'passportnum', 'traveldocumentnumber', 'documentnumber'],
  passportExpiry: ['passportexpiry', 'passportexpirydate', 'passportexpiration', 'passportvalidtill', 'passportvaliduntil', 'dateofexpiry', 'expirydate'],
  email: ['email', 'emailaddress', 'mail', 'emailid'],
  phone: ['phone', 'phonenumber', 'mobile', 'mobilenumber', 'mobileno', 'contactnumber', 'contactno', 'telephone', 'tel'],
  address: ['address', 'postaladdress', 'homeaddress', 'permanentaddress', 'streetaddress'],
  education: ['education', 'qualification', 'highestqualification', 'lastqualification', 'previouseducation'],
  program: ['program', 'programme', 'course', 'intendedcourse', 'programofstudy', 'courseapplied'],
  country: ['destination', 'destinationcountry', 'studycountry', 'countryofstudy'],
};

export const SELECT_THRESHOLD = 80;

export function targetLabel(t: Target, data?: ClientData): string {
  if (t === 'externalId') return 'Client ID';
  if (t.startsWith('custom:')) {
    const key = t.slice(7);
    return data?.custom?.find((c) => c.key === key)?.label ?? key;
  }
  return CANONICAL_FIELDS.find((f) => f.key === t)?.label ?? t;
}

/** Options for the teach-mode dropdown for this client. */
export function targetOptions(data: ClientData): { value: Target; label: string }[] {
  return [
    { value: 'externalId', label: 'Client ID' },
    ...CANONICAL_FIELDS.map((f) => ({ value: f.key as Target, label: f.label })),
    ...(data.custom ?? []).map((c) => ({ value: `custom:${c.key}`, label: `${c.label} (custom)` })),
  ];
}

export function isDateTarget(t: Target, data?: ClientData): boolean {
  if (t === 'birthDate' || t === 'passportExpiry') return true;
  if (t.startsWith('custom:')) return data?.custom?.find((c) => c.key === t.slice(7))?.type === 'date';
  return false;
}

/** The raw stored value for a target (ISO for dates). */
export function rawValue(t: Target, data: ClientData, externalId: string): string {
  if (t === 'externalId') return externalId;
  if (t.startsWith('custom:')) return data.custom?.find((c) => c.key === t.slice(7))?.value ?? '';
  const v = (data as Record<string, unknown>)[t];
  return typeof v === 'string' ? v : '';
}

/** Reads a date format from a placeholder or title such as "DD/MM/YYYY" or "yyyy-mm-dd". */
export function formatFromHint(hint: string): DateFormat | null {
  const h = hint.toUpperCase().replace(/\s+/g, ' ');
  if (/\bDD\s*\/\s*MM\s*\/\s*YYYY\b/.test(h)) return 'DD/MM/YYYY';
  if (/\bMM\s*\/\s*DD\s*\/\s*YYYY\b/.test(h)) return 'MM/DD/YYYY';
  if (/\bYYYY\s*-\s*MM\s*-\s*DD\b/.test(h)) return 'YYYY-MM-DD';
  if (/\bDD MMM YYYY\b/.test(h)) return 'DD MMM YYYY';
  return null;
}

export function dateFormatFor(field: ScannedField): DateFormat | null {
  if (field.kind === 'date') return 'YYYY-MM-DD';
  return formatFromHint(`${field.placeholder} ${field.label}`);
}

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** Finds the select option for a value: exact (normalized) text or value only. */
export function pickOption(field: ScannedField, value: string): string | null {
  const want = norm(value);
  if (!want) return null;
  const hit = (field.options ?? []).find((o) => o.value !== '' && (norm(o.text) === want || norm(o.value) === want));
  return hit ? hit.value : null;
}

function guess(field: ScannedField): { target: Target; source: MatchSource; score: number } | null {
  const ac = field.autocomplete.split(/\s+/).pop() ?? '';
  if (AUTOCOMPLETE[ac]) return { target: AUTOCOMPLETE[ac]!, source: 'autocomplete', score: 100 };
  for (const attr of [field.name, field.id]) {
    const n = normalizeHeader(attr.replace(/([a-z])([A-Z])/g, '$1 $2'));
    if (!n) continue;
    for (const [t, words] of Object.entries(WORDS)) if (words.includes(n)) return { target: t, source: 'name', score: 80 };
  }
  const label = normalizeHeader(field.label.replace(/\(.*?\)|\[.*?\]|\*/g, ''));
  if (label) {
    for (const [t, words] of Object.entries(WORDS)) if (words.includes(label)) return { target: t, source: 'label', score: 80 };
    // "Contains" matches are weaker: they always need review.
    for (const [t, words] of Object.entries(WORDS)) if (words.some((w) => w.length >= 5 && label.includes(w))) return { target: t, source: 'label', score: 50 };
  }
  return null;
}

/** Path pattern for templates: numeric or id-like segments become `*`. */
export function pathPatternOf(path: string): string {
  return (
    path
      .split('/')
      .map((s) => (/^\d+$|^[0-9a-f]{8,}$|^[0-9a-f-]{20,}$/i.test(s) ? '*' : s))
      .join('/') || '/'
  );
}

export function pathMatches(pattern: string, path: string): boolean {
  return pathPatternOf(path) === pattern;
}

const normLabel = (s: string) => norm(s).replace(/[*:]/g, '').trim();

/** Compares a template with the scanned page. */
export function detectDrift(template: FieldTemplate, scan: ScanResult): Drift[] {
  const out: Drift[] = [];
  for (const m of template.mappings) {
    const f = scan.fields.find((x) => x.selector === m.selector);
    if (!f) out.push({ selector: m.selector, label: m.label, target: m.target, problem: 'missing' });
    else if (normLabel(f.label) !== normLabel(m.label)) out.push({ selector: m.selector, label: m.label, target: m.target, problem: 'label-changed' });
  }
  return out;
}

/** Turns a target + transform into the value to write, with a review reason when needed. */
export function resolveValue(
  field: ScannedField,
  target: Target,
  data: ClientData,
  externalId: string,
  transform?: DateFormat,
): { value: string | null; transform?: DateFormat; review: string | null } {
  const raw = rawValue(target, data, externalId).trim();
  if (!raw) return { value: null, review: 'This client has no value for this field.' };
  if (isDateTarget(target, data)) {
    const fmt = field.kind === 'date' ? 'YYYY-MM-DD' : (transform ?? dateFormatFor(field));
    if (!fmt) return { value: null, review: 'Choose the date format this page expects.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { value: null, review: 'The stored date is not a full date. Fix it in the client profile.' };
    return { value: formatIsoDate(raw, fmt), transform: fmt, review: null };
  }
  if (field.kind === 'select') {
    const opt = pickOption(field, raw);
    if (opt === null) return { value: null, review: 'No option on the page matches this value. Choose it by hand.' };
    return { value: opt, review: null };
  }
  return { value: raw.replace(/[\r\n]+/g, field.kind === 'textarea' ? '\n' : ' '), review: null };
}

export function buildPreview(
  scan: ScanResult,
  data: ClientData,
  externalId: string,
  template: FieldTemplate | null,
): { rows: PreviewRow[]; drift: Drift[] } {
  const drift = template ? detectDrift(template, scan) : [];
  const drifted = new Set(drift.map((d) => d.selector));
  const used = new Set<Target>();
  const rows: PreviewRow[] = scan.fields.map((field) => {
    const tm = template?.mappings.find((m) => m.selector === field.selector);
    let target: Target | null = null;
    let source: MatchSource = 'none';
    let score = 0;
    let transform: DateFormat | undefined;
    let driftNote: string | undefined;
    if (tm && !drifted.has(tm.selector)) {
      target = tm.target;
      source = 'template';
      score = 110;
      transform = tm.transform;
    } else {
      if (tm) driftNote = `The label changed from “${tm.label}”. Check the field and save the template again.`;
      const g = guess(field);
      if (g) ({ target, source, score } = g);
    }
    return finishRow(field, target, source, score, data, externalId, transform, driftNote);
  });
  // One target per page unless a template says otherwise: keep the strongest, demote the rest.
  const order = [...rows].sort((a, b) => b.score - a.score);
  for (const r of order) {
    if (!r.target || r.source === 'template') continue;
    if (used.has(r.target)) {
      r.selected = false;
      r.review = `Another field also looks like ${targetLabel(r.target, data)}. Check which one is right.`;
    }
    used.add(r.target);
  }
  return { rows, drift };
}

/** Builds (or rebuilds after a manual change) one preview row. */
export function finishRow(
  field: ScannedField,
  target: Target | null,
  source: MatchSource,
  score: number,
  data: ClientData,
  externalId: string,
  transform?: DateFormat,
  drift?: string,
): PreviewRow {
  if (!target) return { fid: field.fid, field, target: null, source: 'none', score: 0, value: null, review: null, selected: false, drift };
  const r = resolveValue(field, target, data, externalId, transform);
  let review = r.review;
  if (!review && source !== 'manual' && source !== 'template' && score < SELECT_THRESHOLD) review = 'Weak match. Check that this is the right field.';
  if (!review && drift) review = drift;
  const selected = r.value !== null && !review && !field.hasValue;
  if (!review && field.hasValue) review = 'The field already has a value. Tick it to replace that value.';
  return { fid: field.fid, field, target, source, score, value: r.value, transform: r.transform, review, selected, drift };
}

/** Mappings to save as a site template from the current preview (teach mode). */
export function templateMappings(rows: PreviewRow[]): FieldTemplateMapping[] {
  return rows
    .filter((r) => r.target)
    .map((r) => ({ selector: r.field.selector, label: r.field.label, target: r.target!, ...(r.transform ? { transform: r.transform } : {}) }));
}

/** Reads a form value back into ISO for date comparisons. */
export function formValueToIso(value: string, fmt: DateFormat | undefined): string | null {
  if (!value.trim()) return null;
  if (!fmt) return parseDate(value, null);
  if (fmt === 'DD MMM YYYY') {
    const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(value.trim());
    if (!m) return null;
    const mi = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2]!.toLowerCase());
    return mi < 0 ? null : parseDate(`${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`, null);
  }
  return parseDate(value, fmt === 'DD/MM/YYYY' ? 'DMY' : fmt === 'MM/DD/YYYY' ? 'MDY' : 'YMD');
}
