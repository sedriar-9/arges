/**
 * DocMatch basic rules (spec §4.4, Phase 2). Compares one client's profile with
 * the values on the current form page and runs the agency's readiness rules.
 * Pure: it sees one client only. It never changes the profile or the page.
 *
 * Statuses: match, mismatch, missing, uncertain, not_checked. A source that is
 * absent is "not checked", never a pass. These checks are about consistency
 * only: they make no claim about authenticity or legal eligibility.
 */
import { CANONICAL_FIELDS, type ClientData } from '../../schemas/records';
import type { DateFormat } from '../smartcopy/fields';
import { formValueToIso, isDateTarget, rawValue, targetLabel, type Target } from '../fill/match';

export const RULE_VERSION = 'docmatch-basic-1';

export type CheckStatus = 'match' | 'mismatch' | 'missing' | 'uncertain' | 'not_checked';
export type Severity = 'error' | 'warning' | 'info';

export interface CheckSettings {
  /** Warn when the passport expires within this many months of today. */
  expiryMonths: number;
  /** Profile fields the agency requires before submission. */
  requiredFields: Target[];
}

export const DEFAULT_SETTINGS: CheckSettings = {
  expiryMonths: 6,
  requiredFields: ['fullName', 'birthDate', 'nationality', 'passportNumber', 'passportExpiry', 'email'],
};

/** A value read from the form page for one target. */
export interface FormObservation {
  target: Target;
  /** Page label, for the report. */
  label: string;
  value: string;
  /** Date format used on the page, when known. */
  transform?: DateFormat;
}

export interface RuleResult {
  /** Stable per rule and field, used to carry manual resolutions forward. */
  id: string;
  kind: 'field' | 'expiry' | 'required';
  target?: Target;
  label: string;
  profile: string | null;
  document: string | null;
  form: string | null;
  status: CheckStatus;
  severity: Severity;
  detail: string;
  /** Fingerprint of the compared values; a resolution only carries over while it is unchanged. */
  fp: string;
}

export interface Override {
  ruleId: string;
  fp: string;
  reason: string;
  at: string;
}

export interface FormSource {
  origin: string;
  path: string;
  title: string;
}

const ws = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
const fold = (s: string) => ws(s).toLowerCase();
const noMarks = (s: string) => fold(s).normalize('NFD').replace(/\p{M}/gu, '');

function compareText(target: Target, profile: string, form: string): { status: CheckStatus; detail: string } {
  if (target === 'passportNumber') {
    if (profile.trim() === form.trim()) return { status: 'match', detail: 'Exactly the same.' };
    const squash = (s: string) => s.replace(/\s+/g, '').toUpperCase();
    if (squash(profile) === squash(form)) return { status: 'mismatch', detail: 'Differs only in spacing or letter case. Passport numbers must match exactly.' };
    return { status: 'mismatch', detail: 'The passport numbers differ.' };
  }
  if (fold(profile) === fold(form)) return { status: 'match', detail: ws(profile) === ws(form) ? 'Same value.' : 'Same value, ignoring letter case and spacing.' };
  if (noMarks(profile) === noMarks(form)) return { status: 'uncertain', detail: 'Differs only in accents. Check the spelling against the passport.' };
  return { status: 'mismatch', detail: 'The values differ.' };
}

function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(d, last));
  return dt.toISOString().slice(0, 10);
}

export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** A value read from a client document (OCR), for the "Document" column. */
export interface DocumentObservation {
  target: Target;
  /** Normalized (ISO for dates). */
  value: string;
  documentName: string;
  /** False while the OCR value has not been verified by a check digit or accepted by a person. */
  trusted: boolean;
}

type Cmp = { status: CheckStatus; detail: string };

function compareForm(target: Target, data: ClientData, profile: string | null, obs: FormObservation): Cmp {
  const formVal = obs.value.trim();
  if (!profile && !formVal) return { status: 'not_checked', detail: 'Empty in the profile and on the page.' };
  if (!profile) return { status: 'missing', detail: 'The page has a value but the client profile does not.' };
  if (!formVal) return { status: 'missing', detail: 'Not filled in on the page.' };
  if (isDateTarget(target, data)) {
    const iso = formValueToIso(formVal, obs.transform);
    if (!iso) return { status: 'uncertain', detail: 'The date on the page could not be read without guessing its format.' };
    return iso === profile ? { status: 'match', detail: 'Same date on the page.' } : { status: 'mismatch', detail: `The page date reads as ${iso}.` };
  }
  return compareText(target, profile, formVal);
}

function compareDocument(target: Target, data: ClientData, profile: string | null, doc: DocumentObservation): Cmp {
  const where = `in ${doc.documentName}`;
  if (!profile) return { status: 'missing', detail: `The document has a value but the client profile does not (${where}).` };
  let c: Cmp;
  if (isDateTarget(target, data)) c = doc.value === profile ? { status: 'match', detail: `Same date ${where}.` } : { status: 'mismatch', detail: `The document date is ${doc.value} (${where}).` };
  else {
    const t = compareText(target, profile, doc.value);
    c = { status: t.status, detail: `${t.detail.replace(/\.$/, '')} (${where}).` };
  }
  // OCR that nobody has confirmed never counts as a pass.
  if (!doc.trusted && c.status === 'match') return { status: 'uncertain', detail: `Matches, but the document value was read by OCR and not verified (${where}).` };
  if (!doc.trusted && c.status === 'mismatch') return { status: 'mismatch', detail: `${c.detail} The OCR reading was not verified, so check the document itself.` };
  return c;
}

const RANK: Record<CheckStatus, number> = { mismatch: 4, uncertain: 3, missing: 2, match: 1, not_checked: 0 };

export function runChecks(input: {
  data: ClientData;
  externalId: string;
  form: FormObservation[] | null;
  documents?: DocumentObservation[] | null;
  settings: CheckSettings;
  today?: string;
}): RuleResult[] {
  const { data, externalId, form, settings } = input;
  const documents = input.documents ?? null;
  const today = input.today ?? todayIso();
  const out: RuleResult[] = [];

  // 1. Field consistency: profile vs form page vs documents.
  const targets: Target[] = [...CANONICAL_FIELDS.map((f) => f.key as Target), ...(data.custom ?? []).map((c) => `custom:${c.key}`)];
  for (const obs of [...(form ?? []), ...(documents ?? [])]) if (!targets.includes(obs.target)) targets.push(obs.target);
  for (const target of targets) {
    const profile = rawValue(target, data, externalId).trim() || null;
    const obs = form?.find((o) => o.target === target);
    const doc = documents?.find((o) => o.target === target);
    if (!profile && !obs && !doc) continue;
    const label = targetLabel(target, data);
    const formVal = obs ? obs.value.trim() || null : null;
    const docVal = doc ? doc.value || null : null;
    const base = { id: `field:${target}`, kind: 'field' as const, target, label, profile, document: docVal, form: formVal, fp: `${profile ?? ''}|${formVal ?? ''}|${docVal ?? ''}` };
    const parts: Cmp[] = [];
    if (obs) parts.push(compareForm(target, data, profile, obs));
    if (doc) parts.push(compareDocument(target, data, profile, doc));
    if (!parts.length) {
      out.push({ ...base, status: 'not_checked', severity: 'info', detail: form || documents ? 'Not found on the page or in the client’s documents.' : 'No form page or document was checked.' });
      continue;
    }
    const worst = parts.reduce((a, b) => (RANK[b.status] > RANK[a.status] ? b : a));
    const detail = parts.map((p) => p.detail).join(' ');
    const severity: Severity = worst.status === 'match' || worst.status === 'not_checked' ? 'info' : worst.status === 'mismatch' ? 'error' : 'warning';
    out.push({ ...base, status: worst.status, severity, detail });
  }

  // 2. Passport validity window (agency setting, not a statement of visa law).
  const expiry = data.passportExpiry?.trim() ?? '';
  const months = settings.expiryMonths;
  const expRule = { id: 'expiry:passport', kind: 'expiry' as const, target: 'passportExpiry', label: `Passport valid ${months}+ months`, profile: expiry || null, document: null, form: null, fp: `${expiry}|${months}|${today}` };
  if (!expiry) out.push({ ...expRule, status: 'missing', severity: 'warning', detail: 'No passport expiry date in the profile.' });
  else if (expiry < today) out.push({ ...expRule, status: 'mismatch', severity: 'error', detail: 'The passport has expired.' });
  else if (expiry < addMonths(today, months)) out.push({ ...expRule, status: 'mismatch', severity: 'error', detail: `Expires within ${months} months of today (agency setting).` });
  else out.push({ ...expRule, status: 'match', severity: 'info', detail: `Valid for more than ${months} months from today.` });

  // 3. Required profile fields (agency checklist).
  for (const target of settings.requiredFields) {
    const v = rawValue(target, data, externalId).trim();
    out.push({
      id: `required:${target}`,
      kind: 'required',
      target,
      label: `Required: ${targetLabel(target, data)}`,
      profile: v || null,
      document: null,
      form: null,
      status: v ? 'match' : 'missing',
      severity: v ? 'info' : 'error',
      detail: v ? 'Present in the profile.' : 'Missing from the profile.',
      fp: v ? 'present' : 'absent',
    });
  }
  return out;
}

/** Keeps manual resolutions whose rule saw exactly the same values. */
export function carryOverrides(results: RuleResult[], previous: Override[]): Override[] {
  return previous.filter((o) => results.some((r) => r.id === o.ruleId && r.fp === o.fp));
}

export function summarize(results: RuleResult[], overrides: Override[]): Record<CheckStatus | 'resolved', number> {
  const out = { match: 0, mismatch: 0, missing: 0, uncertain: 0, not_checked: 0, resolved: 0 };
  for (const r of results) {
    if (r.status !== 'match' && overrides.some((o) => o.ruleId === r.id && o.fp === r.fp)) out.resolved++;
    else out[r.status]++;
  }
  return out;
}

export const STATUS_LABELS: Record<CheckStatus, string> = {
  match: 'Match',
  mismatch: 'Mismatch',
  missing: 'Missing',
  uncertain: 'Uncertain',
  not_checked: 'Not checked',
};

function csvCell(v: string): string {
  // Neutralize spreadsheet formulas and quote everything.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** CSV report for ONE client and one check. */
export function reportCsv(input: {
  externalId: string;
  displayName: string;
  createdAt: string;
  results: RuleResult[];
  overrides: Override[];
  source: FormSource | null;
}): string {
  const lines: string[][] = [
    ['ARGES DocMatch report'],
    ['Client', `${input.displayName} (${input.externalId})`],
    ['Checked at', input.createdAt],
    ['Rule version', RULE_VERSION],
    ['Form page', input.source ? `${input.source.origin}${input.source.path}` : 'none'],
    ['Note', 'Consistency check only. Not a statement of authenticity or eligibility.'],
    [],
    ['Check', 'Profile', 'Document', 'Form', 'Status', 'Detail', 'Resolved manually', 'Reason', 'Resolved at'],
  ];
  for (const r of input.results) {
    const o = input.overrides.find((x) => x.ruleId === r.id && x.fp === r.fp);
    lines.push([r.label, r.profile ?? '', r.document ?? 'not checked', r.form ?? '', STATUS_LABELS[r.status], r.detail, o ? 'yes' : '', o?.reason ?? '', o?.at ?? '']);
  }
  return lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
