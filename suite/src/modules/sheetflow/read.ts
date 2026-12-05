/** Reads a user-selected CSV or XLSX file into a Workbook. Detects type from content. */
import { csvToTable, decodeText } from './csv';
import { ImportFileError, MAX_FILE_BYTES, type Workbook } from './table';
import { readXlsx } from './xlsx';

export async function readSpreadsheet(name: string, bytes: Uint8Array): Promise<Workbook> {
  if (bytes.length > MAX_FILE_BYTES) throw new ImportFileError('TOO_LARGE', 'The file is larger than 20 MB.');
  if (!bytes.length) throw new ImportFileError('EMPTY', 'The file is empty.');
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const isOle = bytes[0] === 0xd0 && bytes[1] === 0xcf;
  if (isZip || isOle) {
    return { sourceName: name, format: 'xlsx', sheets: await readXlsx(bytes), warnings: [] };
  }
  // Reject binary content that is neither a workbook nor text.
  const sample = bytes.subarray(0, 4096);
  if (sample.some((b) => b === 0)) throw new ImportFileError('UNSUPPORTED', 'Choose a .csv or .xlsx file.');
  const { text, warning } = decodeText(bytes);
  return { sourceName: name, format: 'csv', sheets: [csvToTable(text, name)], warnings: warning ? [warning] : [] };
}
