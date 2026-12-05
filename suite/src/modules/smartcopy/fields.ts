/** Builds the copyable field cards for ONE client. Pure: it sees no other client. */
import { CANONICAL_FIELDS, type ClientData } from '../../schemas/records';

export type DateFormat = 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD MMM YYYY';
export const DATE_FORMATS: DateFormat[] = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatIsoDate(iso: string, format: DateFormat): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  switch (format) {
    case 'YYYY-MM-DD':
      return iso;
    case 'DD/MM/YYYY':
      return `${d}/${mo}/${y}`;
    case 'MM/DD/YYYY':
      return `${mo}/${d}/${y}`;
    case 'DD MMM YYYY':
      return `${d} ${MONTHS[Number(mo) - 1]} ${y}`;
  }
}

export function maskValue(value: string): string {
  if (value.length <= 3) return '•'.repeat(value.length);
  return '•'.repeat(value.length - 3) + value.slice(-3);
}

export interface CopyField {
  key: string;
  label: string;
  group: string;
  /** The value that a copy puts on the clipboard. */
  value: string;
  /** True for values hidden until the user reveals them. */
  secret: boolean;
}

export function copyFields(externalId: string, data: ClientData, dateFormat: DateFormat): CopyField[] {
  const out: CopyField[] = [{ key: 'externalId', label: 'Client ID', group: 'Personal', value: externalId, secret: false }];
  const hasFull = !!data.fullName;
  if (!hasFull) out.push({ key: 'displayName', label: 'Name', group: 'Personal', value: data.displayName, secret: false });
  for (const f of CANONICAL_FIELDS) {
    const raw = data[f.key];
    if (!raw) continue;
    const value = f.kind === 'date' ? formatIsoDate(raw, dateFormat) : raw.replace(/\s+/g, ' ').trim();
    out.push({ key: f.key, label: f.label, group: f.group, value, secret: f.kind === 'secret' });
  }
  for (const c of data.custom ?? []) {
    if (!c.value) continue;
    out.push({ key: c.key, label: c.label, group: 'Custom', value: c.type === 'date' ? formatIsoDate(c.value, dateFormat) : c.value, secret: false });
  }
  return out;
}
