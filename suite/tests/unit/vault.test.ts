import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { Vault, VAULT_SESSION_KEY, failureDelayMs } from '../../src/security/vault';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

describe('vault lock / unlock (Phase 0 exit gate)', () => {
  it('starts uninitialized, then is unlocked after creation', async () => {
    const { vault } = freshEnv();
    expect(await vault.status()).toBe('uninitialized');
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    expect(await vault.status()).toBe('unlocked');
    await expect(vault.getKey()).resolves.toBeDefined();
  });

  it('rejects weak passphrases and a second vault', async () => {
    const { vault } = freshEnv();
    await expect(vault.create('short', { iterations: TEST_ITERATIONS })).rejects.toMatchObject({ code: 'WEAK_PASSPHRASE' });
    await expect(vault.create('aaaaaaaaaaaaaaaa', { iterations: TEST_ITERATIONS })).rejects.toMatchObject({ code: 'WEAK_PASSPHRASE' });
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    await expect(vault.create(PASS, { iterations: TEST_ITERATIONS })).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
  });

  it('locks, refuses the key while locked, and unlocks with the right passphrase only', async () => {
    const { vault, repos } = freshEnv();
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    const client = await repos.createClient({ externalId: 'T-1', data: { displayName: 'Test Person' } });

    await vault.lock();
    expect(await vault.status()).toBe('locked');
    await expect(vault.getKey()).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(repos.getClient(client.id)).rejects.toMatchObject({ code: 'LOCKED' });

    await expect(vault.unlock('not the passphrase')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    expect(await vault.status()).toBe('locked');

    await vault.unlock(PASS);
    expect(await vault.status()).toBe('unlocked');
    expect((await repos.getClient(client.id)).data.displayName).toBe('Test Person');
  });

  it('never stores the passphrase or the raw key in IndexedDB', async () => {
    const { vault, db } = freshEnv();
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    const dump = JSON.stringify(await db.settings.toArray(), (_k, v) => (v instanceof Uint8Array ? Array.from(v) : v));
    expect(dump).not.toContain(PASS);
    const session = (await fakeBrowser.storage.session.get(VAULT_SESSION_KEY))[VAULT_SESSION_KEY] as string;
    const rawKey = Array.from(Uint8Array.from(atob(session), (c) => c.charCodeAt(0)));
    expect(dump).not.toContain(JSON.stringify(rawKey).slice(1, -1));
  });

  it('shares the unlocked state across pages and locking anywhere locks everywhere', async () => {
    const { vault, db } = freshEnv();
    const otherPage = new Vault(() => db);
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    await expect(otherPage.getKey()).resolves.toBeDefined();
    await otherPage.lock();
    await expect(vault.getKey()).rejects.toMatchObject({ code: 'LOCKED' });
  });

  it('a browser restart (session storage cleared) leaves the vault locked', async () => {
    const { vault } = freshEnv();
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    await fakeBrowser.storage.session.clear();
    expect(await vault.status()).toBe('locked');
  });

  it('locks after the idle timeout but not before', async () => {
    let t = 1_000_000;
    const { vault } = freshEnv(() => t);
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    await vault.setIdleMinutes(5);
    t += 4 * 60_000;
    expect(await vault.lockIfIdle()).toBe(false);
    await vault.touch();
    t += 4 * 60_000;
    expect(await vault.lockIfIdle()).toBe(false);
    t += 61_000;
    expect(await vault.lockIfIdle()).toBe(true);
    expect(await vault.status()).toBe('locked');
  });

  it('throttles repeated wrong passphrases', async () => {
    let t = 5_000_000;
    const { vault } = freshEnv(() => t);
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    await vault.lock();
    for (let i = 0; i < 5; i++) await expect(vault.unlock('wrong passphrase!!')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    await expect(vault.unlock(PASS)).rejects.toMatchObject({ code: 'THROTTLED' });
    t += failureDelayMs(5);
    await vault.unlock(PASS);
    expect(await vault.status()).toBe('unlocked');
  });

  it('changes the passphrase without re-encrypting data', async () => {
    const { vault, repos } = freshEnv();
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    const c = await repos.createClient({ externalId: 'T-2', data: { displayName: 'Kept Person' } });
    await vault.changePassphrase(PASS, 'a different long passphrase', { iterations: TEST_ITERATIONS });
    await vault.lock();
    await expect(vault.unlock(PASS)).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    await vault.unlock('a different long passphrase');
    expect((await repos.getClient(c.id)).data.displayName).toBe('Kept Person');
  });
});
