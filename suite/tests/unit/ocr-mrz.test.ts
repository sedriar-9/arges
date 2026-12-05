import { describe, expect, it } from 'vitest';
import { mrzCheckDigit, parseMRZ } from '../../src/modules/ocr/engine/mrz';
import { needsReview, toExtraction } from '../../src/modules/ocr/passport';
import { MRZ_SPECIMEN } from '../fixtures/files';

describe('MRZ (from IVAC Autofiller Pro, adapted)', () => {
  it('computes ICAO check digits', () => {
    expect(mrzCheckDigit('L898902C3')).toBe('6');
    expect(mrzCheckDigit('740812')).toBe('2');
    expect(mrzCheckDigit('120415')).toBe('9');
  });

  it('parses the ICAO specimen with every check digit agreeing', () => {
    const r = parseMRZ(MRZ_SPECIMEN.join('\n'));
    expect(r).toMatchObject({ ok: true, confident: true, compositeValid: true, surname: 'ERIKSSON', givenName: 'ANNA MARIA', passNo: 'L898902C3', nationality: 'UTO', dob: '12/08/1974', passExpire: '15/04/2012', gender: 'Female' });
    expect(r.unverified).toEqual([]);
  });

  it('maps a verified read to client fields, with names and nationality still needing a look', () => {
    const r = parseMRZ(MRZ_SPECIMEN.join('\n'));
    const v = Object.fromEntries(toExtraction(r).map((x) => [x.target, x]));
    expect(v.passportNumber).toMatchObject({ value: 'L898902C3', status: 'verified' });
    expect(v.birthDate).toMatchObject({ value: '1974-08-12', raw: '12/08/1974', status: 'verified' });
    expect(v.passportExpiry).toMatchObject({ value: '2012-04-15', status: 'verified' });
    expect(v.fullName).toMatchObject({ value: 'ANNA MARIA ERIKSSON', status: 'review' });
    expect(v.nationality).toMatchObject({ value: 'UTO', status: 'review' });
    expect(v['custom:sex']).toMatchObject({ value: 'Female' });
  });

  it('flags a value whose check digit fails, and never marks it verified', () => {
    // Date of birth digit changed 740812 -> 740813: its check digit (2) no longer agrees.
    const bad = MRZ_SPECIMEN[1]!.replace('7408122', '7408132');
    const r = parseMRZ(`${MRZ_SPECIMEN[0]}\n${bad}`);
    const dob = toExtraction(r).find((x) => x.target === 'birthDate')!;
    expect(dob.status).toBe('review');
    expect(needsReview(dob)).toBe(true);
    expect(r.corrected.includes('dob') || r.unverified.includes('dob')).toBe(true);
  });

  it('repairs a classic OCR confusion only when the check digit confirms it, and still asks for review', () => {
    // O read instead of 0 in the expiry date.
    const misread = MRZ_SPECIMEN[1]!.replace('1204159', '12O4159');
    const r = parseMRZ(`${MRZ_SPECIMEN[0]}\n${misread}`);
    expect(r.passExpire).toBe('15/04/2012');
    expect(r.corrected).toContain('passExpire');
    expect(toExtraction(r).find((x) => x.target === 'passportExpiry')!.status).toBe('review');
  });

  it('reports nothing when there is no machine-readable zone', () => {
    expect(parseMRZ('just some text\nnot a passport').ok).toBe(false);
  });
});
