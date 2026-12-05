/** RFC 4180 CSV reading. All values stay text, so leading zeros survive. */
import { ImportFileError, MAX_COLUMNS, MAX_DATA_ROWS, textCell, type SheetTable } from './table';

export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const ch of text.slice(0, 64 * 1024)) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === '\n') break;
    else if (!inQuotes && ch in counts) counts[ch as keyof typeof counts]++;
  }
  const best = (Object.entries(counts) as [',' | ';' | '\t', number][]).sort((a, b) => b[1] - a[1])[0]!;
  return best[1] > 0 ? best[0] : ',';
}

export function parseCsv(input: string, delimiter = detectDelimiter(input)): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let i = 0;
  let inQuotes = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i++;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Drop trailing fully-empty rows.
  while (rows.length && rows[rows.length - 1]!.every((v) => v === '')) rows.pop();
  return rows;
}

/** Decodes bytes as UTF-8, falling back to Windows-1252 with a warning. */
export function decodeText(bytes: Uint8Array): { text: string; warning?: string } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return {
      text: new TextDecoder('windows-1252').decode(bytes),
      warning: 'The file is not UTF-8, so it was read as Windows-1252. Check accented characters in the preview.',
    };
  }
}

export function csvToTable(text: string, name = 'CSV'): SheetTable {
  const rows = parseCsv(text);
  if (!rows.length) throw new ImportFileError('EMPTY', 'The file has no rows.');
  if (rows.length > MAX_DATA_ROWS + 1) throw new ImportFileError('TOO_MANY_ROWS', `The file has more than ${MAX_DATA_ROWS} rows. Split it into smaller files.`);
  if (rows.some((r) => r.length > MAX_COLUMNS)) throw new ImportFileError('UNSUPPORTED', `The file has more than ${MAX_COLUMNS} columns.`);
  return { name, rows: rows.map((r) => r.map(textCell)) };
}
