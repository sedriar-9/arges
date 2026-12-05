/**
 * Minimal, read-only XLSX reader (Office Open XML) built on JSZip and the
 * browser's DOMParser. It reads cell values exactly as stored, never runs
 * macros or formulas, and reports formulas that have no saved result.
 *
 * Why not SheetJS: the npm-registry build is outdated with known advisories,
 * and the maintained build is only published on the vendor CDN. This reader
 * covers what import needs: shared/inline strings, numbers as stored text,
 * booleans, errors, real date cells, and zero-padded number formats.
 */
import JSZip from 'jszip';
import { EMPTY, ImportFileError, MAX_COLUMNS, MAX_DATA_ROWS, type Cell, type SheetTable } from './table';

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58]);

function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new ImportFileError('CORRUPT', 'The spreadsheet is damaged.');
  return doc;
}

function els(parent: Document | Element, name: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS('*', name));
}

function children(parent: Element, name: string): Element[] {
  return Array.from(parent.children).filter((c) => c.localName === name);
}

function isDateFormat(code: string): boolean {
  const stripped = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '');
  // A day or year token makes it a date format; month-only "mm" is ambiguous with minutes.
  return !/general/i.test(stripped) && /[dy]/i.test(stripped);
}

function zeroPadWidth(code: string): number | null {
  return /^0+$/.test(code) && code.length > 1 ? code.length : null;
}

/** Excel serial day number → YYYY-MM-DD. */
export function serialToIso(serial: number, date1904 = false): string {
  const whole = Math.floor(serial);
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(epoch + whole * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function resolveTarget(target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = `xl/${target}`.split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.') out.push(p);
  }
  return out.join('/');
}

export async function readXlsx(bytes: Uint8Array): Promise<SheetTable[]> {
  // Encrypted workbooks are OLE compound files, not zip archives.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new ImportFileError('ENCRYPTED', 'This workbook is password-protected or in the old .xls format. Save it as an unprotected .xlsx or .csv.');
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new ImportFileError('CORRUPT', 'This file is not a readable .xlsx workbook.');
  }
  const read = async (path: string) => zip.file(path)?.async('string');
  if (zip.file('xl/vbaProject.bin')) {
    // Macros are never executed; reading values from a macro workbook is safe.
  }
  const wbXml = await read('xl/workbook.xml');
  const relsXml = await read('xl/_rels/workbook.xml.rels');
  if (!wbXml || !relsXml) throw new ImportFileError('CORRUPT', 'This file is not a readable .xlsx workbook.');
  const wb = parseXml(wbXml);
  const date1904 = els(wb, 'workbookPr').some((e) => ['1', 'true'].includes(e.getAttribute('date1904') ?? ''));
  const rels = new Map(els(parseXml(relsXml), 'Relationship').map((r) => [r.getAttribute('Id') ?? '', r.getAttribute('Target') ?? '']));

  const shared: string[] = [];
  const ssXml = await read('xl/sharedStrings.xml');
  if (ssXml) {
    for (const si of els(parseXml(ssXml), 'si')) {
      // Concatenate text runs, skipping phonetic hints.
      shared.push(
        els(si, 't')
          .filter((t) => t.parentElement?.localName !== 'rPh')
          .map((t) => t.textContent ?? '')
          .join(''),
      );
    }
  }

  const styleDate: boolean[] = [];
  const stylePad: (number | null)[] = [];
  const stylesXml = await read('xl/styles.xml');
  if (stylesXml) {
    const st = parseXml(stylesXml);
    const custom = new Map(els(st, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') ?? '']));
    const cellXfs = els(st, 'cellXfs')[0];
    for (const xf of cellXfs ? children(cellXfs, 'xf') : []) {
      const id = Number(xf.getAttribute('numFmtId') ?? 0);
      const code = custom.get(id);
      styleDate.push(code !== undefined ? isDateFormat(code) : BUILTIN_DATE_FORMATS.has(id));
      stylePad.push(code !== undefined ? zeroPadWidth(code) : null);
    }
  }

  const sheets: SheetTable[] = [];
  for (const sheet of els(wb, 'sheet')) {
    const name = sheet.getAttribute('name') ?? `Sheet ${sheets.length + 1}`;
    const rid = sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? sheet.getAttribute('r:id') ?? '';
    const target = rels.get(rid);
    const xml = target ? await read(resolveTarget(target)) : undefined;
    if (!xml) continue;
    const doc = parseXml(xml);
    const rows: Cell[][] = [];
    for (const row of els(doc, 'row')) {
      const r = Number(row.getAttribute('r') ?? rows.length + 1) - 1;
      if (r > MAX_DATA_ROWS) throw new ImportFileError('TOO_MANY_ROWS', `“${name}” has more than ${MAX_DATA_ROWS} rows. Split it into smaller files.`);
      const cells: Cell[] = [];
      let next = 0;
      for (const c of children(row, 'c')) {
        const ref = c.getAttribute('r');
        const ci = ref ? colIndex(ref) : next;
        next = ci + 1;
        if (ci >= MAX_COLUMNS) throw new ImportFileError('UNSUPPORTED', `“${name}” has more than ${MAX_COLUMNS} columns.`);
        const t = c.getAttribute('t') ?? 'n';
        const s = Number(c.getAttribute('s') ?? 0);
        const v = children(c, 'v')[0]?.textContent ?? null;
        const hasFormula = children(c, 'f').length > 0;
        let cell: Cell;
        if (t === 'inlineStr') {
          const text = els(c, 't').map((x) => x.textContent ?? '').join('');
          cell = text ? { text, kind: 'text' } : EMPTY;
        } else if (v === null || v === '') {
          cell = hasFormula ? { text: '', kind: 'formula-no-value' } : EMPTY;
        } else if (t === 's') {
          const text = shared[Number(v)] ?? '';
          cell = text ? { text, kind: 'text' } : EMPTY;
        } else if (t === 'str') {
          cell = { text: v, kind: 'text' };
        } else if (t === 'b') {
          cell = { text: v === '1' ? 'TRUE' : 'FALSE', kind: 'bool' };
        } else if (t === 'e') {
          cell = { text: v, kind: 'error' };
        } else if (t === 'd') {
          cell = { text: v, kind: 'date', iso: v.slice(0, 10) };
        } else if (styleDate[s] && Number.isFinite(Number(v))) {
          cell = { text: v, kind: 'date', iso: serialToIso(Number(v), date1904) };
        } else {
          const pad = stylePad[s];
          cell = { text: pad && /^\d+$/.test(v) ? v.padStart(pad, '0') : v, kind: 'number' };
        }
        cells[ci] = cell;
      }
      for (let i = 0; i < cells.length; i++) cells[i] ??= EMPTY;
      rows[r] = cells;
    }
    for (let i = 0; i < rows.length; i++) rows[i] ??= [];
    sheets.push({ name, rows });
  }
  if (!sheets.length) throw new ImportFileError('EMPTY', 'The workbook has no readable sheets.');
  return sheets;
}
