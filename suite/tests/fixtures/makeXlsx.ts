/** Builds a small .xlsx in memory with hand-written XML, so tests control every cell. */
import JSZip from 'jszip';

export type XCell =
  | { s: string } // shared string
  | { n: string; style?: number } // number as stored
  | { inline: string }
  | { formula: string; v?: string }
  | { b: boolean }
  | null;

export async function makeXlsx(rows: XCell[][], opts: { sheetName?: string; date1904?: boolean } = {}): Promise<Uint8Array> {
  const strings: string[] = [];
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const col = (i: number) => String.fromCharCode(65 + i);
  const body = rows
    .map((row, r) => {
      const cells = row
        .map((c, i) => {
          if (!c) return '';
          const ref = `${col(i)}${r + 1}`;
          if ('s' in c) {
            strings.push(c.s);
            return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`;
          }
          if ('n' in c) return `<c r="${ref}"${c.style ? ` s="${c.style}"` : ''}><v>${c.n}</v></c>`;
          if ('inline' in c) return `<c r="${ref}" t="inlineStr"><is><t>${esc(c.inline)}</t></is></c>`;
          if ('formula' in c) return `<c r="${ref}"><f>${esc(c.formula)}</f>${c.v !== undefined ? `<v>${c.v}</v>` : ''}</c>`;
          return `<c r="${ref}" t="b"><v>${c.b ? 1 : 0}</v></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${opts.date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets><sheet name="${opts.sheetName ?? 'Students'}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  // Style 0 general, 1 = builtin date (14), 2 = custom "00000" zero padded, 3 = custom "dd/mm/yyyy".
  zip.file(
    'xl/styles.xml',
    '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="00000"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
  );
  zip.file(
    'xl/sharedStrings.xml',
    `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`,
  );
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`);
  return zip.generateAsync({ type: 'uint8array' });
}
