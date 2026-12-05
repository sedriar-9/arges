import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { classifyByName } from '../../src/modules/docready/classify';
import { DEFAULT_TEMPLATE, evaluateChecklist, targetBase, uniqueNames } from '../../src/modules/docready/checklist';
import { FileRejected, inspectFile, sniff } from '../../src/modules/docready/files';
import { extractPages, mergeToPdf, parsePageRanges, reorderPages, rotatePdf } from '../../src/modules/docready/pdfops';
import { makeEncryptedPdf, makePdf, makePng } from '../fixtures/files';

const reject = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as FileRejected).code;
  }
  return 'accepted';
};

describe('file intake', () => {
  it('detects the type from content, not the name', async () => {
    expect(sniff(await makePdf(1))).toBe('pdf');
    expect(sniff(makePng(4, 4))).toBe('png');
    expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(sniff(new TextEncoder().encode('hello.pdf'))).toBeNull();
  });

  it('rejects unsupported, empty, corrupt, encrypted, oversized and over-long files with a reason', async () => {
    expect(await reject(inspectFile(new TextEncoder().encode('MZ executable')))).toBe('UNSUPPORTED');
    expect(await reject(inspectFile(new Uint8Array()))).toBe('EMPTY');
    expect(await reject(inspectFile(new TextEncoder().encode('%PDF-1.7\nthis is not really a pdf')))).toBe('CORRUPT');
    expect(await reject(inspectFile(makeEncryptedPdf()))).toBe('ENCRYPTED');
    expect(await reject(inspectFile(await makePdf(3), { maxBytes: 100, maxPages: 300 }))).toBe('TOO_LARGE');
    expect(await reject(inspectFile(await makePdf(5), { maxBytes: 1e9, maxPages: 4 }))).toBe('TOO_MANY_PAGES');
    expect(await inspectFile(await makePdf(3))).toMatchObject({ kind: 'pdf', pages: 3 });
    expect(await inspectFile(makePng(30, 20))).toMatchObject({ kind: 'png', pages: 1, width: 30, height: 20 });
  });
});

describe('PDF operations', () => {
  it('merges PDFs and images into one new PDF without changing the inputs', async () => {
    const a = await makePdf(2);
    const copy = a.slice();
    const out = await mergeToPdf([{ kind: 'pdf', bytes: a }, { kind: 'png', bytes: makePng(50, 80) }]);
    expect((await PDFDocument.load(out)).getPageCount()).toBe(3);
    expect(a).toEqual(copy);
  });

  it('extracts, reorders and rotates pages', async () => {
    const src = await makePdf(5);
    expect((await PDFDocument.load(await extractPages(src, parsePageRanges('1-2, 5', 5)))).getPageCount()).toBe(3);
    const rotated = await PDFDocument.load(await rotatePdf(src, 90, [2]));
    expect(rotated.getPage(1).getRotation().angle).toBe(90);
    expect(rotated.getPage(0).getRotation().angle).toBe(0);
    await expect(reorderPages(src, [1, 2, 3])).rejects.toThrow(/every page/);
    expect((await PDFDocument.load(await reorderPages(src, [5, 4, 3, 2, 1]))).getPageCount()).toBe(5);
  });

  it('validates page ranges', () => {
    expect(parsePageRanges('3, 1-2, 2', 4)).toEqual([1, 2, 3]);
    expect(() => parsePageRanges('0-2', 4)).toThrow();
    expect(() => parsePageRanges('2-9', 4)).toThrow();
    expect(() => parsePageRanges('abc', 4)).toThrow();
  });
});

describe('checklists and names', () => {
  it('flags a missing required category as incomplete', () => {
    const s = evaluateChecklist(
      [
        { id: 'a', category: 'passport', kind: 'pdf', size: 1000, pages: 1 },
        { id: 'b', category: 'transcript', kind: 'pdf', size: 99 * 1024 * 1024, pages: 1 },
      ],
      DEFAULT_TEMPLATE,
    );
    expect(s.complete).toBe(false);
    expect(Object.fromEntries(s.categories.map((c) => [c.category, c.ok]))).toEqual({ passport: true, transcript: false, certificate: false, photo: false });
    expect(s.docs.find((d) => d.id === 'b')!.problems[0]).toMatch(/Larger than/);
  });

  it('gives the same name a safe unique suffix', () => {
    expect(uniqueNames(['A.pdf', 'a.pdf', 'A.pdf', 'B.jpg'])).toEqual(['A.pdf', 'a_2.pdf', 'A_3.pdf', 'B.jpg']);
    expect(targetBase(DEFAULT_TEMPLATE, { clientId: '00123/x', category: 'passport' })).toBe('00123_x_Passport');
    expect(targetBase({ ...DEFAULT_TEMPLATE, naming: '{family}-{given}-{category}-{n}' }, { clientId: 'x', family: 'Ünal', given: 'Zoë', category: 'offer', n: 2 })).toBe('Unal-Zoe-Offer_letter-2');
  });

  it('classifies by file name and leaves unclear names for a person', () => {
    expect(classifyByName('Rahim_passport_scan.pdf').category).toBe('passport');
    expect(classifyByName('HSC-marksheet.jpg').category).toBe('transcript');
    expect(classifyByName('IMG_2041.jpg').category).toBe('unsorted');
    expect(classifyByName('passport photo.jpg').category).toBe('unsorted');
  });
});
