/** A spreadsheet read into memory: every cell keeps its original text. */
export type CellKind = 'text' | 'number' | 'date' | 'bool' | 'empty' | 'error' | 'formula-no-value';

export interface Cell {
  /** Text exactly as stored or displayed (never re-formatted through a float). */
  text: string;
  kind: CellKind;
  /** For kind 'date': the calendar date as YYYY-MM-DD. */
  iso?: string;
}

export interface SheetTable {
  name: string;
  rows: Cell[][];
}

export interface Workbook {
  sourceName: string;
  format: 'csv' | 'xlsx';
  sheets: SheetTable[];
  warnings: string[];
}

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_DATA_ROWS = 5000;
export const MAX_COLUMNS = 200;

export class ImportFileError extends Error {
  constructor(
    public code: 'TOO_LARGE' | 'UNSUPPORTED' | 'ENCRYPTED' | 'CORRUPT' | 'EMPTY' | 'TOO_MANY_ROWS',
    message: string,
  ) {
    super(message);
    this.name = 'ImportFileError';
  }
}

export const textCell = (text: string): Cell => (text === '' ? { text: '', kind: 'empty' } : { text, kind: 'text' });
export const EMPTY: Cell = { text: '', kind: 'empty' };

export function columnName(index: number): string {
  let s = '';
  let n = index + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
