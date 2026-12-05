import { ArgesDb, setDb } from '../src/repositories/db';
import { Vault, setVault } from '../src/security/vault';
import { Repositories } from '../src/repositories/repos';
import { uuid } from '../src/lib/encoding';

/** Fast but still accepted KDF cost for tests (the minimum the app allows). */
export const TEST_ITERATIONS = 100_000;
export const PASS = 'correct horse battery staple';

export function freshEnv(now: () => number = Date.now) {
  const db = new ArgesDb(`test-${uuid()}`);
  const vault = new Vault(() => db, undefined, now);
  setDb(db);
  setVault(vault);
  const repos = new Repositories(() => db, () => vault);
  return { db, vault, repos };
}
