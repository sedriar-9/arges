// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { applyFill, readValues, scanDocument } from '../../src/modules/fill/dom';
import { buildPreview, detectDrift, finishRow, formFromHint, pathPatternOf, templateMappings, type FieldTemplate } from './fill-helpers';
import type { ClientData } from '../../src/schemas/records';
import { loadPortal, submitted } from '../fixtures/portals/load';

const AMIRA: ClientData = {
  displayName: 'Amira Example',
  fullName: 'Amira Example',
  givenName: 'Amira',
  familyName: 'Example',
  birthDate: '2003-03-25',
  nationality: 'Kenyan',
  passportNumber: '00123',
  passportExpiry: '2031-01-09',
  email: 'amira@example.test',
  phone: '+254 700 000 001',
  address: '1 Test Road\nNairobi',
  education: 'KCSE',
  program: 'BSc Nursing',
};
const BEN: ClientData = { displayName: 'Ben Sample', givenName: 'Ben', familyName: 'Sample', passportNumber: 'P7654321', education: 'BTEC' };

const tpl = (origin: string, path: string, rows: ReturnType<typeof buildPreview>['rows']): FieldTemplate => ({
  id: 't1',
  origin,
  pathPattern: pathPatternOf(path),
  version: 1,
  mappings: templateMappings(rows),
  verifiedAt: '',
  createdAt: '',
  updatedAt: '',
});

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('portal 1: labelled university form', () => {
  it('scans only safe visible fields and says what it skipped', () => {
    loadPortal('university.html');
    const { result } = scanDocument(document, 's1');
    const names = result.fields.map((f) => f.name);
    expect(names).toEqual(['fullName', 'dob', 'nationality', 'passport_no', 'passport_expiry', 'email', 'hobby']);
    const reasons = result.skipped.map((s) => s.reason).sort();
    expect(reasons).toEqual(['captcha', 'hidden', 'hidden', 'otp', 'password', 'payment']);
    expect(result.fields.find((f) => f.name === 'fullName')!.label).toBe('Full name (as in passport) *');
  });

  it('previews dates in the page format, picks select options exactly and keeps leading zeros', () => {
    loadPortal('university.html');
    const { result } = scanDocument(document, 's1');
    const { rows } = buildPreview(result, AMIRA, 'DEMO-0001', null);
    const by = (n: string) => rows.find((r) => r.field.name === n)!;
    expect(by('fullName')).toMatchObject({ target: 'fullName', value: 'Amira Example', selected: true });
    expect(by('dob')).toMatchObject({ target: 'birthDate', value: '25/03/2003', transform: 'DD/MM/YYYY', selected: true });
    expect(by('nationality')).toMatchObject({ value: 'KE', selected: true });
    expect(by('passport_no')).toMatchObject({ value: '00123', selected: true });
    expect(by('passport_expiry')).toMatchObject({ value: '09/01/2031' });
    expect(by('hobby')).toMatchObject({ target: null, selected: false });
  });

  it('fills only approved fields, leaves excluded ones alone and never submits', () => {
    loadPortal('university.html');
    const { result, state } = scanDocument(document, 's1');
    const { rows } = buildPreview(result, AMIRA, 'DEMO-0001', null);
    // The user unticks email.
    const chosen = rows.filter((r) => r.selected && r.field.name !== 'email');
    const out = applyFill(state, location.href, chosen.map((r) => ({ fid: r.fid, value: r.value! })));
    expect(out).not.toBe('STALE');
    expect((out as { status: string }[]).every((o) => o.status === 'filled')).toBe(true);
    const val = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    expect(val('fullName')).toBe('Amira Example');
    expect(val('dob')).toBe('25/03/2003');
    expect(val('passport')).toBe('00123');
    expect((document.getElementById('nat') as HTMLSelectElement).value).toBe('KE');
    expect(val('email')).toBe('');
    expect(val('pw')).toBe('');
    expect(val('otp')).toBe('');
    expect(val('card')).toBe('');
    expect(val('secret')).toBe('');
    expect(submitted()).toBe(false);
  });

  it('needs review for a date field whose format the page does not state', () => {
    loadPortal('university.html');
    document.getElementById('dob')!.removeAttribute('placeholder');
    const { result } = scanDocument(document, 's1');
    const row = buildPreview(result, AMIRA, 'X', null).rows.find((r) => r.field.name === 'dob')!;
    expect(row).toMatchObject({ value: null, selected: false });
    expect(row.review).toMatch(/date format/);
    // Teach mode: the user picks the format.
    const fixed = finishRow(row.field, 'birthDate', 'manual', 100, AMIRA, 'X', 'MM/DD/YYYY');
    expect(fixed).toMatchObject({ value: '03/25/2003', selected: true });
  });

  it('fails safely when the page changed after the scan', () => {
    loadPortal('university.html');
    const { state, result } = scanDocument(document, 's1');
    expect(applyFill(state, 'http://elsewhere.test/', [{ fid: 'f1', value: 'x' }])).toBe('STALE');
    document.getElementById('fullName')!.remove();
    const out = applyFill(state, location.href, [{ fid: result.fields[0]!.fid, value: 'x' }]);
    expect(out).toEqual([{ fid: 'f1', status: 'missing', message: expect.any(String) }]);
  });

  it('refuses to fill a field that became a password field', () => {
    loadPortal('university.html');
    const { state, result } = scanDocument(document, 's1');
    const fid = result.fields.find((f) => f.name === 'hobby')!.fid;
    document.getElementById('hobby')!.setAttribute('type', 'password');
    expect(applyFill(state, location.href, [{ fid, value: 'x' }])).toEqual([{ fid, status: 'failed', message: expect.any(String) }]);
    expect((document.getElementById('hobby') as HTMLInputElement).value).toBe('');
  });
});

describe('portal 2: framework-style visa form', () => {
  it('matches by autocomplete, aria-labelledby and labels, and the page state sees the values', () => {
    loadPortal('visa.html');
    const { result, state } = scanDocument(document, 's2');
    const { rows } = buildPreview(result, AMIRA, 'DEMO-0001', null);
    const t = Object.fromEntries(rows.map((r) => [r.field.id || r.field.name, r.target]));
    expect(t).toEqual({ 'given-x91': 'givenName', 'family-x91': 'familyName', birth: 'birthDate', mobile: 'phone', emailAddress: 'email', homeAddress: 'address' });
    expect(rows.find((r) => r.field.id === 'given-x91')!.field.label).toBe('Given names');
    expect(rows.find((r) => r.field.id === 'birth')!.value).toBe('2003-03-25');
    const out = applyFill(state, location.href, rows.filter((r) => r.selected).map((r) => ({ fid: r.fid, value: r.value! })));
    expect((out as { status: string }[]).map((o) => o.status)).toEqual(Array(6).fill('filled'));
    const app = (window as unknown as { __state: Record<string, string> }).__state;
    expect(app).toEqual({ given: 'Amira', family: 'Example', birth: '2003-03-25', phone: '+254 700 000 001', email: 'amira@example.test', address: '1 Test Road\nNairobi' });
    expect(submitted()).toBe(false);
  });

  it('never splits a full name into given/family names', () => {
    loadPortal('visa.html');
    const { result } = scanDocument(document, 's2');
    const { rows } = buildPreview(result, { displayName: 'Only Full', fullName: 'Only Full' }, 'X', null);
    expect(rows.find((r) => r.target === 'givenName')).toMatchObject({ value: null, selected: false });
  });
});

describe('portal 3: recruitment form, templates and drift', () => {
  it('matches name-only fields, keeps prefilled and unmatched selects for review', () => {
    loadPortal('recruit.html');
    const { result } = scanDocument(document, 's3');
    expect(result.frames).toBe(1);
    expect(result.skipped.map((s) => s.reason)).toEqual(['file']);
    const { rows } = buildPreview(result, AMIRA, 'X', null);
    const by = (n: string) => rows.find((r) => r.field.name === n)!;
    expect(by('first_name')).toMatchObject({ target: 'givenName', value: 'Amira', selected: true });
    expect(by('course')).toMatchObject({ target: 'program', selected: false });
    expect(by('course').review).toMatch(/already has a value/);
    expect(by('citizenship')).toMatchObject({ target: 'nationality', value: null, selected: false });
    expect(by('notes').target).toBeNull();
  });

  it('reuses a saved mapping for another client and detects drift on a changed page', () => {
    loadPortal('recruit.html');
    const first = scanDocument(document, 'a').result;
    const taught = buildPreview(first, AMIRA, 'X', null).rows.map((r) =>
      r.field.name === 'notes' ? finishRow(r.field, 'externalId', 'manual', 100, AMIRA, 'DEMO-0001') : r,
    );
    const template = tpl('http://localhost:3000', '/apply/12345', taught);
    expect(template.pathPattern).toBe('/apply/*');

    // Another client, same page: the template drives the mapping.
    const again = scanDocument(document, 'b').result;
    const forBen = buildPreview(again, BEN, 'B-77', template);
    expect(forBen.drift).toEqual([]);
    expect(forBen.rows.find((r) => r.field.name === 'notes')).toMatchObject({ source: 'template', value: 'B-77', selected: true });
    expect(forBen.rows.find((r) => r.field.name === 'passportNumber')).toMatchObject({ source: 'template', value: 'P7654321' });

    // The portal changes.
    loadPortal('recruit-v2.html');
    const changed = scanDocument(document, 'c').result;
    const drift = detectDrift(template, changed);
    expect(drift.map((d) => [d.target, d.problem]).sort()).toEqual([
      ['education', 'label-changed'],
      ['passportNumber', 'missing'],
    ]);
    const pv = buildPreview(changed, BEN, 'B-77', template);
    const edu = pv.rows.find((r) => r.field.name === 'qualification')!;
    expect(edu.source).not.toBe('template');
    expect(edu.selected).toBe(false);
    expect(edu.review).toMatch(/label changed/);
  });

  it('reads values back for checks without touching the page', () => {
    loadPortal('recruit.html');
    const { result, state } = scanDocument(document, 's');
    const course = result.fields.find((f) => f.name === 'course')!;
    expect(readValues(state, location.href, [course.fid])).toEqual({ [course.fid]: 'Prefilled by recruiter' });
  });
});

describe('date hints', () => {
  it('recognizes common placeholder formats only', () => {
    expect(formFromHint('dd/mm/yyyy')).toBe('DD/MM/YYYY');
    expect(formFromHint('MM / DD / YYYY')).toBe('MM/DD/YYYY');
    expect(formFromHint('YYYY-MM-DD')).toBe('YYYY-MM-DD');
    expect(formFromHint('Enter your birthday')).toBeNull();
  });
});
