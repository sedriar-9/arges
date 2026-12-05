/**
 * Date handling for imports. A text date is only converted with an order the
 * user has chosen (DMY / MDY / YMD); nothing is guessed (spec §4.3). ISO dates
 * and real spreadsheet date cells are unambiguous.
 */
export type DateOrder = 'DMY' | 'MDY' | 'YMD';

const PARTS = /^\s*(\d{1,4})[./\- ](\d{1,2})[./\- ](\d{1,4})\s*$/;
const ISO = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/;

function valid(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** True when the value is an ISO date, which needs no order. */
export function isIsoDate(text: string): boolean {
  const m = ISO.exec(text);
  return !!m && valid(Number(m[1]), Number(m[2]), Number(m[3])) !== null;
}

/** Parses a text date with an explicit order. Returns null if it is not a valid date in that order. */
export function parseDate(text: string, order: DateOrder | null): string | null {
  const iso = ISO.exec(text);
  if (iso) return valid(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const m = PARTS.exec(text);
  if (!m || !order) return null;
  const [a, b, c] = [m[1]!, m[2]!, m[3]!];
  let y: string, mo: string, d: string;
  if (order === 'YMD') [y, mo, d] = [a, b, c];
  else if (order === 'DMY') [d, mo, y] = [a, b, c];
  else [mo, d, y] = [a, b, c];
  // Two-digit years are never expanded: 03 could be 1903 or 2003.
  if (y.length !== 4) return null;
  return valid(Number(y), Number(mo), Number(d));
}

export interface DateEvidence {
  /** Orders that every non-empty, non-ISO value is valid under. */
  possible: DateOrder[];
  /** Values that are not dates in any order (or use a two-digit year). */
  invalid: string[];
  /** Number of values that need an order to be read. */
  needsOrder: number;
}

/** Looks at a column's text values and reports which orders could apply. */
export function dateEvidence(values: string[]): DateEvidence {
  const all: DateOrder[] = ['DMY', 'MDY', 'YMD'];
  let possible = [...all];
  const invalid: string[] = [];
  let needsOrder = 0;
  for (const v of values) {
    if (!v.trim() || isIsoDate(v)) continue;
    const ok = all.filter((o) => parseDate(v, o) !== null);
    if (!ok.length) {
      invalid.push(v);
      continue;
    }
    needsOrder++;
    possible = possible.filter((o) => ok.includes(o));
  }
  return { possible, invalid, needsOrder };
}

export const ORDER_LABELS: Record<DateOrder, string> = {
  DMY: 'Day first (25/03/2003)',
  MDY: 'Month first (03/25/2003)',
  YMD: 'Year first (2003/03/25)',
};
