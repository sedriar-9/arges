export function mrzCharValue(c: string): number;
export function mrzCheckDigit(str: string): string | null;
export function isValidYYMMDD(s: string): boolean;
export function mrzNormalize(text: string): string;
export function mrzExtractLines(text: string): { l1: string; l2: string; l1raw: string };
export function splitMRZNames(l1: string, l1raw?: string): { surname: string; givenName: string };
export interface ParsedMRZ {
  ok: boolean;
  confident?: boolean;
  compositeValid?: boolean;
  surname: string;
  givenName: string;
  passNo: string;
  nationality: string;
  /** DD/MM/YYYY */
  dob: string;
  gender: string;
  /** DD/MM/YYYY */
  passExpire: string;
  personalNo?: string;
  fields: Record<string, boolean>;
  corrected: string[];
  unverified: string[];
  l1: string;
  l2: string;
  l1raw: string;
}
export function parseMRZ(text: string): ParsedMRZ;
export function mrzScore(parsed: ParsedMRZ | null): number;
