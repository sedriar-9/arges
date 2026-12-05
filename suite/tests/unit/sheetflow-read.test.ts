// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseCsv, detectDelimiter, decodeText } from '../../src/modules/sheetflow/csv';
import { readSpreadsheet } from '../../src/modules/sheetflow/read';
import { serialToIso } from '../../src/modules/sheetflow/xlsx';
import { makeXlsx } from '../fixtures/makeXlsx';

const enc = (s: string) => new TextEncoder().encode(s);

describe('CSV reading', () => {
  it('keeps leading zeros, blanks, Unicode, quotes and embedded newlines', () => {
    const rows = parseCsv('﻿id,name,passport,phone,note\n00123,"Rahman, Ahmed",A0012345,01712000000,"line1\nline2 ""quoted"""\n00124,Zoë Ünal,,,\r\n');
    expect(rows).toEqual([
      ['id', 'name', 'passport', 'phone', 'note'],
      ['00123', 'Rahman, Ahmed', 'A0012345', '01712000000', 'line1\nline2 "quoted"'],
      ['00124', 'Zoë Ünal', '', '', ''],
    ]);
  });

  it('detects semicolon and tab delimiters', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t');
    expect(detectDelimiter('"a;b",c\n')).toBe(',');
  });

  it('falls back to Windows-1252 with a warning for non-UTF-8 files', () => {
    const r = decodeText(new Uint8Array([0x5a, 0x6f, 0xeb])); // "Zoë" in cp1252
    expect(r.text).toBe('Zoë');
    expect(r.warning).toBeTruthy();
  });

  it('detects file type from content, not the extension', async () => {
    const wb = await readSpreadsheet('students.xlsx', enc('id,name\n1,A'));
    expect(wb.format).toBe('csv');
    await expect(readSpreadsheet('x.csv', new Uint8Array([1, 0, 2, 0, 3]))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(readSpreadsheet('x.csv', new Uint8Array())).rejects.toMatchObject({ code: 'EMPTY' });
  });
});

describe('XLSX reading', () => {
  it('reads strings, numbers as stored, zero-padded formats, dates and booleans', async () => {
    const bytes = await makeXlsx([
      [{ s: 'ID' }, { s: 'Name' }, { s: 'Phone' }, { s: 'DOB' }, { s: 'DOB2' }, { s: 'Paid' }, { s: 'Zip' }],
      [{ s: '00123' }, { s: 'Zoë Ünal' }, { n: '8801712345678' }, { n: '37787', style: 1 }, { n: '37787', style: 3 }, { b: true }, { n: '123', style: 2 }],
    ]);
    const wb = await readSpreadsheet('a.xlsx', bytes);
    expect(wb.format).toBe('xlsx');
    const [header, row] = wb.sheets[0]!.rows;
    expect(header!.map((c) => c.text)).toEqual(['ID', 'Name', 'Phone', 'DOB', 'DOB2', 'Paid', 'Zip']);
    expect(row![0]).toEqual({ text: '00123', kind: 'text' });
    expect(row![1]!.text).toBe('Zoë Ünal');
    expect(row![2]).toEqual({ text: '8801712345678', kind: 'number' });
    expect(row![3]).toMatchObject({ kind: 'date', iso: '2003-06-15' });
    expect(row![4]).toMatchObject({ kind: 'date', iso: '2003-06-15' });
    expect(row![5]).toEqual({ text: 'TRUE', kind: 'bool' });
    expect(row![6]).toEqual({ text: '00123', kind: 'number' });
  });

  it('flags formulas without a saved value and keeps formulas with one', async () => {
    const bytes = await makeXlsx([[{ s: 'A' }, { s: 'B' }], [{ formula: 'CONCAT("x","y")' }, { formula: '1+1', v: '2' }]]);
    const row = (await readSpreadsheet('f.xlsx', bytes)).sheets[0]!.rows[1]!;
    expect(row[0]!.kind).toBe('formula-no-value');
    expect(row[1]).toEqual({ text: '2', kind: 'number' });
  });

  it('keeps gaps for skipped cells and rows', async () => {
    const bytes = await makeXlsx([[{ s: 'A' }, null, { s: 'C' }], [], [{ inline: 'x' }]]);
    const rows = (await readSpreadsheet('g.xlsx', bytes)).sheets[0]!.rows;
    expect(rows[0]!.map((c) => c.kind)).toEqual(['text', 'empty', 'text']);
    expect(rows[1]).toEqual([]);
    expect(rows[2]![0]!.text).toBe('x');
  });

  it('handles the 1904 date system', () => {
    expect(serialToIso(0, true)).toBe('1904-01-01');
    expect(serialToIso(37787)).toBe('2003-06-15');
  });

  it('rejects encrypted/legacy workbooks and damaged zips gracefully', async () => {
    await expect(readSpreadsheet('p.xlsx', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))).rejects.toMatchObject({ code: 'ENCRYPTED' });
    await expect(readSpreadsheet('d.xlsx', new Uint8Array([0x50, 0x4b, 3, 4, 9, 9, 9]))).rejects.toMatchObject({ code: 'CORRUPT' });
  });
});
