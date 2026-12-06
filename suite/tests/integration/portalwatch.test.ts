import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../../src/modules/portalwatch/normalize';
import { WatchRules, type WatchRule } from '../../src/modules/portalwatch/rules';
import { runChecks, type WatchDeps } from '../../src/modules/portalwatch/runner';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

async function setup() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  const rules = new WatchRules(() => env.db, () => env.vault);
  const a = await env.repos.createClient({ externalId: 'A-1', data: { displayName: 'Anna Example' } });
  let now = Date.parse('2026-12-06T08:00:00Z');
  const pages = new Map<string, Snapshot>();
  const reads: string[] = [];
  const notified: string[] = [];
  const access = new Set<string>(['https://apply.example.edu', 'https://visa.example.gov']);
  const deps: WatchDeps = {
    rules,
    now: () => now,
    hasAccess: async (o) => access.has(o),
    read: async (r: WatchRule) => {
      reads.push(r.label);
      return pages.get(r.label) ?? { kind: 'not_open' };
    },
    notify: async (r) => {
      notified.push(r.label);
    },
    lastOriginRead: new Map(),
  };
  return { ...env, rules, a, deps, pages, reads, notified, access, advance: (ms: number) => (now += ms) };
}

describe('PortalWatch runs', () => {
  it('stores rules sealed, with tokens stripped from the address', async () => {
    const { rules, a, db } = await setup();
    await rules.create({ clientId: a.id, url: 'https://apply.example.edu/status?app=9&token=SECRET', selector: '#status', label: 'Uni status', initialText: 'Under review' });
    const raw = JSON.stringify(await db.watchRules.toArray());
    expect(raw).not.toContain('SECRET');
    expect(raw).not.toContain('Under review');
    expect(raw).not.toContain('#status');
    const [r] = await rules.list();
    expect(r!.url).toBe('https://apply.example.edu/status?app=9');
    expect(r!.baselineText).toBe('Under review');
  });

  it('one change → one event and one notification; unchanged reads add nothing', async () => {
    const s = await setup();
    await s.rules.create({ clientId: s.a.id, url: 'https://apply.example.edu/status', selector: '#s', label: 'Uni', initialText: 'Under review' });
    s.pages.set('Uni', { kind: 'ok', text: 'Under review (09:00)' });
    expect((await runChecks(s.deps)).events).toHaveLength(0);
    s.advance(16 * 60_000);
    s.pages.set('Uni', { kind: 'ok', text: 'Offer made' });
    const r2 = await runChecks(s.deps);
    expect(r2.events).toHaveLength(1);
    expect(r2.events[0]).toMatchObject({ before: 'Under review', after: 'Offer made', suggestion: { status: 'decided' } });
    expect(s.notified).toEqual(['Uni']);
    s.advance(16 * 60_000);
    await runChecks(s.deps);
    expect(await s.rules.events()).toHaveLength(1);
    expect(s.notified).toHaveLength(1);
    expect(await s.rules.unacknowledgedCount()).toBe(1);
  });

  it('a paused rule is never read', async () => {
    const s = await setup();
    const r = await s.rules.create({ clientId: s.a.id, url: 'https://apply.example.edu/status', selector: '#s', label: 'Uni', initialText: 'x' });
    await s.rules.update(r.id, { enabled: false });
    s.pages.set('Uni', { kind: 'ok', text: 'y' });
    const out = await runChecks(s.deps, { force: true });
    expect(out.skipped).toEqual([{ id: r.id, reason: 'paused' }]);
    expect(s.reads).toEqual([]);
  });

  it('throttles: interval respected, one read per site per minute, backoff after failures', async () => {
    const s = await setup();
    await s.rules.create({ clientId: s.a.id, url: 'https://apply.example.edu/a', selector: '#s', label: 'A', initialText: 'x' });
    await s.rules.create({ clientId: s.a.id, url: 'https://apply.example.edu/b', selector: '#s', label: 'B', initialText: 'x' });
    s.pages.set('A', { kind: 'ok', text: 'x' });
    s.pages.set('B', { kind: 'selector_missing', login: true });
    const first = await runChecks(s.deps);
    expect(s.reads).toHaveLength(1); // same site: the second waits
    expect(first.skipped.map((x) => x.reason)).toEqual(['origin_throttled']);
    s.advance(61_000);
    await runChecks(s.deps);
    expect(s.reads).toHaveLength(2);
    const b = (await s.rules.list()).find((r) => r.label === 'B')!;
    expect(b.health).toBe('login_required');
    expect(b.nextEligibleAt - Date.parse(b.lastChecked)).toBe(30 * 60_000); // doubled after one failure
    s.advance(10 * 60_000);
    await runChecks(s.deps);
    expect(s.reads).toHaveLength(2); // nothing due yet
  });

  it('pages that are not open, or sites without permission, are not counted as checks', async () => {
    const s = await setup();
    await s.rules.create({ clientId: s.a.id, url: 'https://apply.example.edu/a', selector: '#s', label: 'Closed', initialText: 'x' });
    await s.rules.create({ clientId: s.a.id, url: 'https://other.example.org/a', selector: '#s', label: 'NoAccess', initialText: 'x' });
    await runChecks(s.deps);
    const rs = await s.rules.list();
    expect(rs.find((r) => r.label === 'Closed')).toMatchObject({ health: 'not_open', lastChecked: '' });
    expect(rs.find((r) => r.label === 'NoAccess')).toMatchObject({ health: 'no_access', lastChecked: '' });
    expect(s.reads).toEqual(['Closed']);
  });

  it('accepting a change makes it the new baseline; deleting a client removes rules and events', async () => {
    const s = await setup();
    const r = await s.rules.create({ clientId: s.a.id, url: 'https://apply.example.edu/a', selector: '#s', label: 'U', initialText: 'Under review' });
    s.pages.set('U', { kind: 'ok', text: 'Interview' });
    await runChecks(s.deps);
    const [ev] = await s.rules.events();
    await s.rules.acknowledge(ev!.id);
    const after = await s.rules.acceptCurrent(r.id);
    expect(after).toMatchObject({ baselineText: 'Interview', health: 'ok' });
    expect(await s.rules.unacknowledgedCount()).toBe(0);
    await s.repos.deleteClient(s.a.id);
    expect(await s.db.watchRules.count()).toBe(0);
    expect(await s.db.watchEvents.count()).toBe(0);
  });
});
