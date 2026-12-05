import { describe, expect, it } from 'vitest';
import { dateEvidence, parseDate } from '../../src/modules/sheetflow/dates';
import { suggestMapping, validateMapping, type ColumnMapping } from '../../src/modules/sheetflow/mapping';
import { buildPlan, planCounts } from '../../src/modules/sheetflow/plan';
import { csvToTable } from '../../src/modules/sheetflow/csv';
import type { Client } from '../../src/repositories/repos';

describe('dates', () => {
  it('never guesses: a text date needs an explicit order', () => {
    expect(parseDate('03/04/2002', null)).toBeNull();
    expect(parseDate('03/04/2002', 'DMY')).toBe('2002-04-03');
    expect(parseDate('03/04/2002', 'MDY')).toBe('2002-03-04');
    expect(parseDate('2002-04-03', null)).toBe('2002-04-03');
    expect(parseDate('31/02/2002', 'DMY')).toBeNull();
    expect(parseDate('03/04/02', 'DMY')).toBeNull(); // two-digit year
  });

  it('reports which orders a column allows', () => {
    expect(dateEvidence(['03/04/2002', '05/06/2001']).possible).toEqual(['DMY', 'MDY']);
    expect(dateEvidence(['25/04/2002', '05/06/2001']).possible).toEqual(['DMY']);
    expect(dateEvidence(['2002-04-25', 'soon']).invalid).toEqual(['soon']);
  });
});

describe('mapping', () => {
  it('suggests canonical fields from common headers', () => {
    const m = suggestMapping(['Student ID', 'Full Name', 'DOB', 'Passport No', 'Mobile', 'E-mail', 'Favourite colour']);
    expect(m.map((x) => (x.kind === 'field' ? x.key : x.kind))).toEqual(['externalId', 'fullName', 'birthDate', 'passportNumber', 'phone', 'email', 'ignore']);
  });

  it('requires an ID (or generated IDs) and a name, and no duplicate targets', () => {
    const headers = ['a', 'b'];
    expect(validateMapping([{ kind: 'ignore' }, { kind: 'ignore' }], headers, { generateIds: false }).length).toBe(2);
    expect(validateMapping([{ kind: 'field', key: 'fullName' }, { kind: 'ignore' }], headers, { generateIds: true })).toEqual([]);
    expect(validateMapping([{ kind: 'field', key: 'email' }, { kind: 'field', key: 'email' }], headers, { generateIds: true }).some((p) => /same field/.test(p.message))).toBe(true);
  });
});

const existing: Client[] = [
  {
    id: 'c1',
    externalId: 'ST-1',
    status: 'active',
    createdAt: '',
    updatedAt: 'u1',
    data: { displayName: 'Existing One', email: 'one@example.com', passportNumber: 'P111' },
  },
];

function plan(csv: string, mapping: ColumnMapping, extra: Partial<Parameters<typeof buildPlan>[0]> = {}) {
  return buildPlan({ table: csvToTable(csv), headerRow: 0, mapping, dateOrders: {}, generateIds: false, existing, today: new Date('2026-12-05T00:00:00Z'), ...extra });
}

describe('import plan', () => {
  const M: ColumnMapping = [{ kind: 'externalId' }, { kind: 'field', key: 'fullName' }, { kind: 'field', key: 'birthDate' }, { kind: 'field', key: 'passportNumber' }, { kind: 'field', key: 'phone' }];

  it('preserves leading zeros and keeps original values separately', () => {
    const p = plan('id,name,dob,passport,phone\n00123,  Ahmed   Rahman ,2003-06-15,a 00123,01712000000', M);
    const r = p.rows[0]!;
    expect(r.externalId).toBe('00123');
    expect(r.data).toMatchObject({ displayName: 'Ahmed Rahman', fullName: 'Ahmed Rahman', passportNumber: 'A00123', phone: '01712000000', birthDate: '2003-06-15' });
    expect(r.data.originals).toEqual({ fullName: '  Ahmed   Rahman ', passportNumber: 'a 00123' });
    expect(r.action).toBe('new');
  });

  it('blocks ambiguous dates until an order is chosen', () => {
    const csv = 'id,name,dob\nA1,X Y,03/04/2002';
    const m: ColumnMapping = [{ kind: 'externalId' }, { kind: 'field', key: 'fullName' }, { kind: 'field', key: 'birthDate' }];
    const blocked = plan(csv, m).rows[0]!;
    expect(blocked.allowed).toEqual(['skip']);
    expect(blocked.issues[0]!.message).toMatch(/Choose how dates/);
    const ok = plan(csv, m, { dateOrders: { 2: 'DMY' } }).rows[0]!;
    expect(ok.data.birthDate).toBe('2002-04-03');
    expect(ok.action).toBe('new');
  });

  it('never splits a full name into given and family names', () => {
    const r = plan('id,name\nA1,Ahmed Rahman', [{ kind: 'externalId' }, { kind: 'field', key: 'fullName' }]).rows[0]!;
    expect(r.data.givenName).toBeUndefined();
    expect(r.data.familyName).toBeUndefined();
  });

  it('finds duplicates by ID, passport or email and defaults them to skip', () => {
    const m: ColumnMapping = [{ kind: 'externalId' }, { kind: 'field', key: 'fullName' }, { kind: 'field', key: 'email' }];
    const p = plan('id,name,email\nst-1,Same ID,\nNEW-1,Same Email,ONE@example.com\nNEW-2,Fresh,', m);
    expect(p.rows[0]!.duplicate?.reason).toBe('id');
    expect(p.rows[0]!.allowed).toEqual(['merge', 'skip']);
    expect(p.rows[1]!.duplicate?.reason).toBe('email');
    expect(p.rows[1]!.allowed).toEqual(['new', 'merge', 'skip']);
    expect(p.rows[0]!.action).toBe('skip');
    expect(p.rows[2]!.action).toBe('new');
    expect(planCounts(p)).toMatchObject({ total: 3, create: 1, skip: 2, duplicates: 2 });
  });

  it('flags repeated IDs in the file, missing names and missing IDs', () => {
    const p = plan('id,name\nA1,One\nA1,Two\nA2,\n,Three', [{ kind: 'externalId' }, { kind: 'field', key: 'fullName' }]);
    expect(p.rows[1]!.issues[0]!.message).toMatch(/also used on row 2/);
    expect(p.rows[2]!.issues.some((i) => /no name/.test(i.message))).toBe(true);
    expect(p.rows[3]!.issues.some((i) => /no client ID/.test(i.message))).toBe(true);
  });

  it('generates unique IDs when asked', () => {
    const p = plan('name\nOne\nTwo', [{ kind: 'field', key: 'fullName' }], { generateIds: true });
    expect(p.rows.map((r) => r.externalId)).toEqual(['IMP-20261205-001', 'IMP-20261205-002']);
  });

  it('keeps typed custom fields and skips empty rows', () => {
    const p = plan('id,name,intake\nA1,One,Sept 2027\n,,\n', [{ kind: 'externalId' }, { kind: 'field', key: 'fullName' }, { kind: 'custom', label: 'Intake', type: 'text' }]);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]!.data.custom).toEqual([{ key: 'custom.intake', label: 'Intake', type: 'text', value: 'Sept 2027' }]);
  });
});
