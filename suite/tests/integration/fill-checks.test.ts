import { describe, expect, it } from 'vitest';
import { Checks } from '../../src/modules/docmatch/checks';
import { DEFAULT_SETTINGS, runChecks } from '../../src/modules/docmatch/rules';
import { findTemplate, listTemplates, saveTemplate } from '../../src/modules/fill/templates';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

async function unlocked() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  return { ...env, checks: new Checks(() => env.db, () => env.vault) };
}

describe('site templates', () => {
  it('saves per origin and path pattern, versions updates and holds no client values', async () => {
    const { db } = await unlocked();
    const m = [{ selector: '#dob', label: 'Date of birth', target: 'birthDate', transform: 'DD/MM/YYYY' as const }];
    const a = await saveTemplate('https://portal.test', '/apply/*', m, db);
    const b = await saveTemplate('https://portal.test', '/apply/*', [...m, { selector: '#e', label: 'Email', target: 'email' }], db);
    expect(b.id).toBe(a.id);
    expect(b.version).toBe(2);
    expect((await findTemplate('https://portal.test', '/apply/*', db))?.mappings).toHaveLength(2);
    expect(await findTemplate('https://other.test', '/apply/*', db)).toBeNull();
    expect(await listTemplates(db)).toHaveLength(1);
    await expect(saveTemplate('chrome://settings', '/', m, db)).rejects.toThrow();
  });
});

describe('DocMatch checks store', () => {
  it('seals results, persists a resolution with reason and timestamp, and keeps clients apart', async () => {
    const { repos, db, checks } = await unlocked();
    const a = await repos.createClient({ externalId: 'A-1', data: { displayName: 'Amira Example', birthDate: '2003-03-25' } });
    const b = await repos.createClient({ externalId: 'B-1', data: { displayName: 'Ben Sample' } });
    const results = runChecks({ data: a.data, externalId: a.externalId, form: [{ target: 'birthDate', label: 'DOB', value: '2003-03-26', transform: 'YYYY-MM-DD' }], settings: DEFAULT_SETTINGS, today: '2026-12-05' });
    const saved = await checks.save({ clientId: a.id, results, source: { origin: 'https://portal.test', path: '/apply', title: 'Apply' } });
    const raw = JSON.stringify(await db.checks.get(saved.id));
    expect(raw).not.toContain('2003-03-26');
    expect(raw).not.toContain('portal.test');

    await expect(checks.resolve(saved.id, 'field:birthDate', ' ')).rejects.toThrow(/reason/);
    const resolved = await checks.resolve(saved.id, 'field:birthDate', 'Portal shows UTC date');
    expect(resolved.overrides[0]).toMatchObject({ ruleId: 'field:birthDate', reason: 'Portal shows UTC date', at: expect.stringMatching(/^\d{4}-/) });

    // A re-run with the same values keeps the resolution.
    const again = await checks.save({ clientId: a.id, results, source: null });
    expect(again.overrides).toHaveLength(1);

    expect(await checks.list(b.id)).toEqual([]);
    expect((await checks.list(a.id)).map((c) => c.clientId)).toEqual([a.id, a.id]);

    // Deleting the client removes its checks.
    await repos.deleteClient(a.id);
    expect(await db.checks.count()).toBe(0);
  });

  it('stores agency rule settings', async () => {
    const { checks } = await unlocked();
    expect(await checks.settings()).toEqual(DEFAULT_SETTINGS);
    await checks.saveSettings({ expiryMonths: 3, requiredFields: ['email'] });
    expect(await checks.settings()).toEqual({ expiryMonths: 3, requiredFields: ['email'] });
    await expect(checks.saveSettings({ expiryMonths: 99, requiredFields: [] })).rejects.toThrow();
  });
});
