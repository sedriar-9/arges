import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { copyFields, formatIsoDate, maskValue } from '../../src/modules/smartcopy/fields';
import { readSelection, selectClient } from '../../src/state/selection';

describe('SmartCopy fields (Phase 1 exit gate)', () => {
  const data = {
    displayName: 'Amira Example',
    fullName: 'Amira  Example',
    birthDate: '2003-06-15',
    passportNumber: 'X0001234',
    custom: [{ key: 'custom.intake', label: 'Intake', type: 'date' as const, value: '2027-09-01' }],
    originals: { fullName: 'AMIRA EXAMPLE' },
  };

  it('formats dates as configured and normalizes whitespace', () => {
    const f = copyFields('DEMO-1', data, 'DD/MM/YYYY');
    expect(f.find((x) => x.key === 'birthDate')!.value).toBe('15/06/2003');
    expect(f.find((x) => x.key === 'fullName')!.value).toBe('Amira Example');
    expect(f.find((x) => x.key === 'custom.intake')!.value).toBe('01/09/2027');
    expect(formatIsoDate('2003-06-15', 'DD MMM YYYY')).toBe('15 Jun 2003');
    expect(formatIsoDate('2003-06-15', 'MM/DD/YYYY')).toBe('06/15/2003');
  });

  it('marks the passport number secret and masks it', () => {
    const p = copyFields('DEMO-1', data, 'YYYY-MM-DD').find((x) => x.key === 'passportNumber')!;
    expect(p.secret).toBe(true);
    expect(maskValue(p.value)).toBe('•••••234');
  });

  it('does not alter the stored original values', () => {
    copyFields('DEMO-1', data, 'DD/MM/YYYY');
    expect(data.fullName).toBe('Amira  Example');
    expect(data.originals.fullName).toBe('AMIRA EXAMPLE');
  });
});

describe('client switching (Phase 1 exit gate)', () => {
  const A = '6f1c2b8e-3b1a-4c55-9d0e-2a1f6f8a9b10';
  const B = '7f1c2b8e-3b1a-4c55-9d0e-2a1f6f8a9b11';
  const CASE = '8f1c2b8e-3b1a-4c55-9d0e-2a1f6f8a9b12';
  const s = () => fakeBrowser.storage.session;

  it('keeps the case when re-selecting the same client and clears it on switch', async () => {
    await selectClient(A, CASE, s());
    expect(await readSelection(s())).toEqual({ clientId: A, caseId: CASE });
    await selectClient(A, null, s());
    expect(await readSelection(s())).toEqual({ clientId: A, caseId: CASE });
    await selectClient(B, null, s());
    expect(await readSelection(s())).toEqual({ clientId: B, caseId: null });
    await selectClient(null, CASE, s());
    expect(await readSelection(s())).toEqual({ clientId: null, caseId: null });
  });
});
