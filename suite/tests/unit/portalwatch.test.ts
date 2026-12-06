import { describe, expect, it } from 'vitest';
import { displayHealth, evaluate, nextEligible, normalize, suggestStatus, type RuleState } from '../../src/modules/portalwatch/normalize';
import { textHash } from '../../src/modules/portalwatch/rules';

const IGN = { timesAndDates: true, phrases: [] };
const empty: RuleState = { baselineHash: '', baselineText: '', lastHash: '', lastText: '', failures: 0 };

describe('PortalWatch normalisation', () => {
  it('collapses whitespace and drops times, dates and relative times', () => {
    expect(normalize('  Status:\n  Under review \t(updated 10:42 AM, 3 Dec 2026)  ', IGN)).toBe('Status: Under review (updated , )');
    expect(normalize('Last checked 2026-12-06T08:00:00Z · 5 minutes ago', IGN)).toBe('Last checked ·');
    expect(normalize('Updated 12/06/2026 at 14:05 GMT+8', IGN)).toBe('Updated at');
    expect(normalize('Status: Submitted on Dec 3, 2026', IGN)).toBe('Status: Submitted on');
    expect(normalize('Under review (09:00)', IGN)).toBe('Under review');
  });

  it('keeps times when asked, and drops literal phrases case-insensitively', () => {
    expect(normalize('Ref 10:42', { timesAndDates: false, phrases: [] })).toBe('Ref 10:42');
    expect(normalize('Status: Pending. Visitors online: 17', { timesAndDates: false, phrases: ['visitors online: 17'] })).toBe('Status: Pending.');
  });

  it('a timestamp-only difference is not a change', () => {
    const a = normalize('Under review — refreshed 09:00', IGN);
    const b = normalize('Under review — refreshed 09:15', IGN);
    expect(textHash(a)).toBe(textHash(b));
  });
});

describe('PortalWatch evaluation', () => {
  const ok = (text: string) => ({ kind: 'ok' as const, text });

  it('first reading sets the baseline without an alert', () => {
    const e = evaluate(empty, ok('Under review'), textHash, IGN);
    expect(e.health).toBe('ok');
    expect(e.change).toBeUndefined();
    expect(e.state.baselineText).toBe('Under review');
  });

  it('a meaningful change alerts once; the same text again does not alert', () => {
    const s0 = evaluate(empty, ok('Under review'), textHash, IGN).state;
    const e1 = evaluate(s0, ok('Offer made'), textHash, IGN);
    expect(e1).toMatchObject({ health: 'changed', change: { before: 'Under review', after: 'Offer made' } });
    const e2 = evaluate(e1.state, ok('Offer made'), textHash, IGN);
    expect(e2.health).toBe('changed');
    expect(e2.change).toBeUndefined();
    const e3 = evaluate(e2.state, ok('Offer made 11:00'), textHash, IGN);
    expect(e3.change).toBeUndefined();
  });

  it('an expired login is marked unavailable and is never a status change', () => {
    const s0 = evaluate(empty, ok('Under review'), textHash, IGN).state;
    const e = evaluate(s0, { kind: 'selector_missing', login: true }, textHash, IGN);
    expect(e.health).toBe('login_required');
    expect(e.change).toBeUndefined();
    expect(e.state.lastText).toBe('Under review');
    expect(e.state.failures).toBe(1);
  });

  it('a missing area is reported as such, not as a change', () => {
    const s0 = evaluate(empty, ok('Under review'), textHash, IGN).state;
    const e = evaluate(s0, { kind: 'selector_missing', login: false }, textHash, IGN);
    expect(e.health).toBe('selector_missing');
    expect(e.change).toBeUndefined();
    // When the area comes back unchanged, still no alert.
    const back = evaluate(e.state, ok('Under review'), textHash, IGN);
    expect(back.health).toBe('ok');
    expect(back.change).toBeUndefined();
  });

  it('a page that is not open is not a check', () => {
    const e = evaluate(empty, { kind: 'not_open' }, textHash, IGN);
    expect(e).toMatchObject({ health: 'not_open', checked: false });
  });
});

describe('PortalWatch scheduling and health', () => {
  it('backs off after failures, capped at a day', () => {
    expect(nextEligible(0, 15, 0)).toBe(15 * 60_000);
    expect(nextEligible(0, 15, 2)).toBe(60 * 60_000);
    expect(nextEligible(0, 60, 50)).toBe(24 * 60 * 60_000);
    expect(nextEligible(0, 15, 50)).toBe(15 * 64 * 60_000);
    expect(nextEligible(0, 1, 0)).toBe(15 * 60_000); // minimum interval
  });

  it('paused wins; stale shows when the last check is older than three intervals', () => {
    const base = { enabled: true, health: 'ok' as const, lastChecked: new Date(0).toISOString(), interval: 15 };
    expect(displayHealth({ ...base, enabled: false }, 10 ** 10)).toBe('paused');
    expect(displayHealth(base, 44 * 60_000)).toBe('ok');
    expect(displayHealth(base, 46 * 60_000)).toBe('stale');
    expect(displayHealth({ ...base, health: 'login_required' }, 10 ** 10)).toBe('login_required');
    expect(displayHealth(base, 0, true)).toBe('locked');
  });

  it('proposes a case status from the new text', () => {
    expect(suggestStatus('Decision: Offer made')).toMatchObject({ status: 'decided' });
    expect(suggestStatus('Your application was unsuccessful')).toMatchObject({ status: 'decided', reason: 'mentions a refusal' });
    expect(suggestStatus('Interview scheduled')).toMatchObject({ status: 'awaiting' });
    expect(suggestStatus('Action required: upload transcript')).toMatchObject({ status: 'in_progress' });
    expect(suggestStatus('Application received')).toMatchObject({ status: 'submitted' });
    expect(suggestStatus('Hello')).toBeNull();
  });
});
