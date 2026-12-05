import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, carryOverrides, reportCsv, runChecks, summarize, type FormObservation } from '../../src/modules/docmatch/rules';
import type { ClientData } from '../../src/schemas/records';

const DATA: ClientData = {
  displayName: 'Amira Example',
  fullName: 'Amira Example',
  birthDate: '2003-03-25',
  nationality: 'Kenyan',
  passportNumber: 'AK1234567',
  passportExpiry: '2027-01-09',
  email: 'amira@example.test',
};
const TODAY = '2026-12-05';
const run = (form: FormObservation[] | null, data = DATA) => runChecks({ data, externalId: 'DEMO-1', form, settings: DEFAULT_SETTINGS, today: TODAY });
const get = (rs: ReturnType<typeof run>, id: string) => rs.find((r) => r.id === id)!;

describe('DocMatch basic rules', () => {
  it('flags a conflicting date of birth', () => {
    const rs = run([{ target: 'birthDate', label: 'DOB', value: '26/03/2003', transform: 'DD/MM/YYYY' }]);
    expect(get(rs, 'field:birthDate')).toMatchObject({ status: 'mismatch', severity: 'error', form: '26/03/2003' });
  });

  it('matches the same date written in the page format', () => {
    const rs = run([{ target: 'birthDate', label: 'DOB', value: '25/03/2003', transform: 'DD/MM/YYYY' }]);
    expect(get(rs, 'field:birthDate').status).toBe('match');
  });

  it('does not pass a date it cannot read without guessing', () => {
    const rs = run([{ target: 'birthDate', label: 'DOB', value: '03/04/2003' }]);
    expect(get(rs, 'field:birthDate').status).toBe('uncertain');
  });

  it('marks an absent source as not checked, never as a pass', () => {
    const rs = run(null);
    expect(get(rs, 'field:fullName')).toMatchObject({ status: 'not_checked', form: null, document: null });
    const rs2 = run([{ target: 'email', label: 'Email', value: 'amira@example.test' }]);
    expect(get(rs2, 'field:fullName').status).toBe('not_checked');
    expect(get(rs2, 'field:email').status).toBe('match');
  });

  it('normalizes whitespace and case for text, but passport numbers must match exactly', () => {
    const rs = run([
      { target: 'fullName', label: 'Name', value: '  amira   EXAMPLE ' },
      { target: 'passportNumber', label: 'Passport', value: 'ak1234567' },
    ]);
    expect(get(rs, 'field:fullName').status).toBe('match');
    expect(get(rs, 'field:passportNumber')).toMatchObject({ status: 'mismatch' });
    expect(get(rs, 'field:passportNumber').detail).toMatch(/spacing or letter case/);
  });

  it('treats accent-only differences as uncertain', () => {
    const rs = run([{ target: 'fullName', label: 'Name', value: 'Amíra Example' }]);
    expect(get(rs, 'field:fullName').status).toBe('uncertain');
  });

  it('reports values missing on either side', () => {
    const rs = run([
      { target: 'email', label: 'Email', value: '' },
      { target: 'phone', label: 'Phone', value: '+1 555' },
    ]);
    expect(get(rs, 'field:email').status).toBe('missing');
    expect(get(rs, 'field:phone').status).toBe('missing');
  });

  it('applies the configurable passport validity window', () => {
    expect(get(run(null), 'expiry:passport')).toMatchObject({ status: 'mismatch' }); // 2027-01-09 < 2027-06-05
    const three = runChecks({ data: DATA, externalId: 'x', form: null, settings: { ...DEFAULT_SETTINGS, expiryMonths: 1 }, today: TODAY });
    expect(get(three, 'expiry:passport').status).toBe('match');
    expect(get(run(null, { ...DATA, passportExpiry: '2026-01-01' }), 'expiry:passport').detail).toMatch(/expired/);
    expect(get(run(null, { ...DATA, passportExpiry: '' }), 'expiry:passport').status).toBe('missing');
  });

  it('checks required profile fields', () => {
    const rs = run(null, { displayName: 'No details' });
    expect(get(rs, 'required:passportNumber')).toMatchObject({ status: 'missing', severity: 'error' });
  });

  it('carries a manual resolution only while the compared values are unchanged', () => {
    const before = run([{ target: 'fullName', label: 'Name', value: 'Amira Exampel' }]);
    const r = get(before, 'field:fullName');
    const ov = [{ ruleId: r.id, fp: r.fp, reason: 'Portal truncates names', at: '2026-12-05T10:00:00Z' }];
    expect(summarize(before, ov).resolved).toBe(1);
    expect(carryOverrides(run([{ target: 'fullName', label: 'Name', value: 'Amira Exampel' }]), ov)).toHaveLength(1);
    expect(carryOverrides(run([{ target: 'fullName', label: 'Name', value: 'Someone Else' }]), ov)).toHaveLength(0);
  });

  it('exports a report for one client with resolution reasons and safe cells', () => {
    const rs = run([{ target: 'fullName', label: 'Name', value: '=HYPERLINK("x")' }]);
    const r = get(rs, 'field:fullName');
    const csv = reportCsv({ externalId: 'DEMO-1', displayName: 'Amira Example', createdAt: '2026-12-05T10:00:00Z', results: rs, overrides: [{ ruleId: r.id, fp: r.fp, reason: 'checked by phone', at: 't' }], source: { origin: 'https://portal.test', path: '/apply', title: 'Apply' } });
    expect(csv).toContain('"Rule version","docmatch-basic-1"');
    expect(csv).toContain('"https://portal.test/apply"');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"checked by phone"');
    expect(csv).not.toMatch(/Ben|DEMO-2/);
  });
});
