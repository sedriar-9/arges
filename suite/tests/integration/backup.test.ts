import { describe, expect, it } from 'vitest';
import { applyRestore, createBackup, parseEnvelope, previewRestore, readBackup, wipeAllData } from '../../src/backup/backup';
import { loadDemoData } from '../../src/fixtures/demo';
import { Vault } from '../../src/security/vault';
import { Repositories } from '../../src/repositories/repos';
import { ArgesDb } from '../../src/repositories/db';
import { uuid } from '../../src/lib/encoding';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';
import { fakeBrowser } from 'wxt/testing/fake-browser';

const BACKUP_PASS = 'backup passphrase 2026';
const opts = (env: { db: ArgesDb; vault: Vault }) => ({ db: env.db, vault: env.vault });

async function seeded() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  await loadDemoData(env.repos);
  return env;
}

describe('encrypted backup and restore (Phase 0 exit gate)', () => {
  it('produces an envelope with no plaintext client data', async () => {
    const env = await seeded();
    const text = await createBackup(BACKUP_PASS, { ...opts(env), iterations: TEST_ITERATIONS });
    expect(text).not.toContain('Amira');
    expect(text).not.toContain('DEMO-0001');
    expect(text).not.toContain('example.com');
    const env1 = parseEnvelope(text);
    expect(env1.format).toBe('arges-backup');
    expect(env1.checksum.value).toMatch(/^[0-9a-f]{64}$/);
  });

  it('round-trips into a brand-new vault on another profile with a different vault passphrase', async () => {
    const a = await seeded();
    const before = await a.repos.listClients();
    const beforeCases = (await a.repos.listCases()).length;
    const beforeTasks = (await a.repos.listTasks()).length;
    const text = await createBackup(BACKUP_PASS, { ...opts(a), iterations: TEST_ITERATIONS });

    fakeBrowser.reset(); // a different browser profile
    const db = new ArgesDb(`b-${uuid()}`);
    const vault = new Vault(() => db);
    const repos = new Repositories(() => db, () => vault);
    await vault.create('another vault passphrase', { iterations: TEST_ITERATIONS });

    const payload = await readBackup(text, BACKUP_PASS);
    const preview = await previewRestore(payload, { db, vault });
    expect(preview.clients).toMatchObject({ incoming: 3, added: 3, conflicts: 0 });
    await applyRestore(payload, 'skip', { db, vault });

    const after = await repos.listClients();
    expect(after.map((c) => [c.id, c.externalId, c.data]).sort()).toEqual(before.map((c) => [c.id, c.externalId, c.data]).sort());
    expect((await repos.listCases()).length).toBe(beforeCases);
    expect((await repos.listTasks()).length).toBe(beforeTasks);
    // Restored data is sealed with the new vault's key.
    await vault.lock();
    await expect(repos.listClients()).rejects.toMatchObject({ code: 'LOCKED' });
  });

  it('detects identical rows and conflicts, and honours skip vs replace', async () => {
    const env = await seeded();
    const text = await createBackup(BACKUP_PASS, { ...opts(env), iterations: TEST_ITERATIONS });
    const [first] = await env.repos.listClients();
    await env.repos.updateClient(first!.id, { data: { notes: 'changed after backup' } });

    const payload = await readBackup(text, BACKUP_PASS);
    const preview = await previewRestore(payload, opts(env));
    expect(preview.clients).toMatchObject({ incoming: 3, added: 0, identical: 2, conflicts: 1 });

    await applyRestore(payload, 'skip', opts(env));
    expect((await env.repos.getClient(first!.id)).data.notes).toBe('changed after backup');
    await applyRestore(payload, 'replace', opts(env));
    expect((await env.repos.getClient(first!.id)).data.notes).toBeUndefined();
  });

  it('reports a wrong passphrase, a damaged file and a non-backup file distinctly', async () => {
    const env = await seeded();
    const text = await createBackup(BACKUP_PASS, { ...opts(env), iterations: TEST_ITERATIONS });
    await expect(readBackup(text, 'not the backup passphrase')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });

    const env1 = JSON.parse(text);
    const ct = atob(env1.ciphertext);
    env1.ciphertext = btoa(String.fromCharCode(ct.charCodeAt(0) ^ 1) + ct.slice(1));
    await expect(readBackup(JSON.stringify(env1), BACKUP_PASS)).rejects.toMatchObject({ code: 'CORRUPT' });

    await expect(readBackup('{"hello":1}', BACKUP_PASS)).rejects.toMatchObject({ code: 'NOT_A_BACKUP' });
    await expect(readBackup('not json', BACKUP_PASS)).rejects.toMatchObject({ code: 'NOT_A_BACKUP' });
  });

  it('refuses backups from a newer app version', async () => {
    const env = await seeded();
    const env1 = JSON.parse(await createBackup(BACKUP_PASS, { ...opts(env), iterations: TEST_ITERATIONS }));
    env1.schemaVersion = 999;
    expect(() => parseEnvelope(JSON.stringify(env1))).toThrow(expect.objectContaining({ code: 'NEWER_VERSION' }));
  });

  it('requires an unlocked vault to back up and to restore', async () => {
    const env = await seeded();
    const text = await createBackup(BACKUP_PASS, { ...opts(env), iterations: TEST_ITERATIONS });
    const payload = await readBackup(text, BACKUP_PASS);
    await env.vault.lock();
    await expect(createBackup(BACKUP_PASS, opts(env))).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(applyRestore(payload, 'replace', opts(env))).rejects.toMatchObject({ code: 'LOCKED' });
  });

  it('a restore that fails part-way writes nothing', async () => {
    const env = await seeded();
    const text = await createBackup(BACKUP_PASS, { ...opts(env), iterations: TEST_ITERATIONS });
    const payload = await readBackup(text, BACKUP_PASS);

    const target = freshEnv();
    await target.vault.create(PASS, { iterations: TEST_ITERATIONS });
    // Two clients with the same externalId? No: break the unique mailLinks index instead.
    payload.stores.mailLinks = [
      { id: 'm1', clientId: '', caseId: '', accountRef: 'a', messageRef: 'x' },
      { id: 'm2', clientId: '', caseId: '', accountRef: 'a', messageRef: 'x' },
    ];
    await expect(applyRestore(payload, 'replace', opts(target))).rejects.toThrow();
    expect(await target.db.clients.count()).toBe(0);
    expect(await target.db.mailLinks.count()).toBe(0);
  });

  it('never includes the vault key metadata, and wipe removes everything', async () => {
    const env = await seeded();
    const payload = await readBackup(await createBackup(BACKUP_PASS, { ...opts(env), iterations: TEST_ITERATIONS }), BACKUP_PASS);
    expect(payload.stores.settings?.some((s) => s.key === 'vault')).toBe(false);

    await wipeAllData(opts(env));
    expect(await env.vault.status()).toBe('uninitialized');
    for (const t of env.db.tables) expect(await t.count()).toBe(0);
  });
});
