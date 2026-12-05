/**
 * The local vault: one passphrase protects every sensitive record.
 *
 * Key hierarchy
 *   passphrase --PBKDF2--> key-encryption key (never stored)
 *   random data key (AES-256-GCM) --wrapped by KEK--> stored in settings['vault']
 *
 * While unlocked, the raw data key is kept in chrome.storage.session. That
 * area lives in memory only, is never written to disk, is cleared when the
 * browser restarts or the extension reloads, and by default is readable only
 * by extension pages (not content scripts). Every extension page (workspace,
 * side panel, popup) reads it from there, so unlocking once unlocks all of
 * them, and locking anywhere locks everywhere.
 *
 * There is deliberately no recovery path: a forgotten passphrase means the
 * data cannot be decrypted. Encrypted backups use their own passphrase.
 */
import { browser } from 'wxt/browser';
import { fromBase64, nowIso, toBase64, utf8, uuid } from '../lib/encoding';
import {
  CryptoError,
  KDF_DEFAULT_ITERATIONS,
  KDF_MIN_ITERATIONS,
  decryptBytes,
  deriveKey,
  encryptBytes,
  exportRawKey,
  generateDataKey,
  importRawKey,
  newKdfParams,
  type KdfParams,
  type SealedBox,
} from './crypto';
import { getDb, type ArgesDb } from '../repositories/db';

export const VAULT_FORMAT_VERSION = 1;
export const MIN_PASSPHRASE_LENGTH = 12;
export const DEFAULT_IDLE_MINUTES = 15;
const WRAP_AAD = utf8.encode('arges-vault-key-v1');

const SESSION_KEY = 'vault.key';
const SESSION_ACTIVITY = 'vault.lastActivity';
const SESSION_FAILURES = 'vault.failures';
const SETTINGS_VAULT = 'vault';
const SETTINGS_IDLE = 'vault.idleMinutes';

export interface VaultMeta {
  formatVersion: number;
  keyId: string;
  kdf: KdfParams;
  wrappedKey: SealedBox;
  createdAt: string;
  updatedAt: string;
}

export type VaultStatus = 'uninitialized' | 'locked' | 'unlocked';

export class VaultError extends Error {
  constructor(
    public code:
      | 'LOCKED'
      | 'WRONG_PASSPHRASE'
      | 'ALREADY_EXISTS'
      | 'NOT_INITIALIZED'
      | 'WEAK_PASSPHRASE'
      | 'THROTTLED'
      | 'UNSUPPORTED_VERSION',
    message: string,
    public retryAfterMs = 0,
  ) {
    super(message);
    this.name = 'VaultError';
  }
}

export function checkPassphrase(passphrase: string): string | null {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return `Use at least ${MIN_PASSPHRASE_LENGTH} characters. A short sentence works well.`;
  }
  if (new Set(passphrase).size < 5) return 'Use a passphrase with more variety.';
  return null;
}

/** Delay after repeated wrong passphrases: none for 5 tries, then 2s doubling to 5 min. */
export function failureDelayMs(failures: number): number {
  if (failures < 5) return 0;
  return Math.min(2000 * 2 ** (failures - 5), 5 * 60_000);
}

interface Failures {
  count: number;
  last: number;
}

export class Vault {
  /** In-memory, non-extractable copy for this page. */
  private key: CryptoKey | undefined;
  private keyFingerprint: string | undefined;

  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly session = browser.storage.session,
    private readonly now: () => number = Date.now,
  ) {}

  async meta(): Promise<VaultMeta | undefined> {
    const row = await this.db().settings.get(SETTINGS_VAULT);
    return row?.value as VaultMeta | undefined;
  }

  async status(): Promise<VaultStatus> {
    if (!(await this.meta())) return 'uninitialized';
    const stored = await this.session.get(SESSION_KEY);
    return stored[SESSION_KEY] ? 'unlocked' : 'locked';
  }

  async create(passphrase: string, opts: { iterations?: number } = {}): Promise<void> {
    if (await this.meta()) throw new VaultError('ALREADY_EXISTS', 'A vault already exists on this browser profile.');
    const problem = checkPassphrase(passphrase);
    if (problem) throw new VaultError('WEAK_PASSPHRASE', problem);

    const kdf = newKdfParams(opts.iterations ?? KDF_DEFAULT_ITERATIONS);
    const kek = await deriveKey(passphrase, kdf);
    const dataKey = await generateDataKey();
    const raw = await exportRawKey(dataKey);
    const wrappedKey = await encryptBytes(kek, raw, WRAP_AAD);
    const at = nowIso();
    const meta: VaultMeta = { formatVersion: VAULT_FORMAT_VERSION, keyId: uuid(), kdf, wrappedKey, createdAt: at, updatedAt: at };
    await this.db().settings.put({ key: SETTINGS_VAULT, value: meta });
    await this.holdKey(raw);
    raw.fill(0);
  }

  async unlock(passphrase: string): Promise<void> {
    const meta = await this.requireMeta();
    const failures = await this.failures();
    const wait = failureDelayMs(failures.count) - (this.now() - failures.last);
    if (wait > 0) {
      throw new VaultError('THROTTLED', `Too many attempts. Try again in ${Math.ceil(wait / 1000)} s.`, wait);
    }
    let raw: Uint8Array<ArrayBuffer>;
    try {
      const kek = await deriveKey(passphrase, meta.kdf);
      raw = await decryptBytes(kek, meta.wrappedKey, WRAP_AAD);
    } catch (e) {
      if (e instanceof CryptoError && e.code === 'DECRYPT_FAILED') {
        await this.session.set({ [SESSION_FAILURES]: { count: failures.count + 1, last: this.now() } });
        throw new VaultError('WRONG_PASSPHRASE', 'That passphrase is not correct.');
      }
      throw e;
    }
    await this.session.remove(SESSION_FAILURES);
    await this.holdKey(raw);
    raw.fill(0);
  }

  async lock(): Promise<void> {
    this.key = undefined;
    this.keyFingerprint = undefined;
    await this.session.remove([SESSION_KEY, SESSION_ACTIVITY]);
  }

  /** Returns the data key, or throws LOCKED. */
  async getKey(): Promise<CryptoKey> {
    const stored = (await this.session.get(SESSION_KEY))[SESSION_KEY] as string | undefined;
    if (!stored) {
      this.key = undefined;
      this.keyFingerprint = undefined;
      throw new VaultError('LOCKED', 'The vault is locked.');
    }
    if (!this.key || this.keyFingerprint !== stored) {
      const raw = fromBase64(stored);
      this.key = await importRawKey(raw, false);
      raw.fill(0);
      this.keyFingerprint = stored;
    }
    return this.key;
  }

  async changePassphrase(current: string, next: string, opts: { iterations?: number } = {}): Promise<void> {
    const meta = await this.requireMeta();
    const problem = checkPassphrase(next);
    if (problem) throw new VaultError('WEAK_PASSPHRASE', problem);
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = await decryptBytes(await deriveKey(current, meta.kdf), meta.wrappedKey, WRAP_AAD);
    } catch {
      throw new VaultError('WRONG_PASSPHRASE', 'The current passphrase is not correct.');
    }
    const kdf = newKdfParams(opts.iterations ?? Math.max(meta.kdf.iterations, KDF_DEFAULT_ITERATIONS));
    const wrappedKey = await encryptBytes(await deriveKey(next, kdf), raw, WRAP_AAD);
    raw.fill(0);
    await this.db().settings.put({ key: SETTINGS_VAULT, value: { ...meta, kdf, wrappedKey, updatedAt: nowIso() } });
  }

  /** Records user activity, which postpones the idle lock. */
  async touch(): Promise<void> {
    if ((await this.status()) === 'unlocked') await this.session.set({ [SESSION_ACTIVITY]: this.now() });
  }

  async idleMinutes(): Promise<number> {
    const row = await this.db().settings.get(SETTINGS_IDLE);
    return typeof row?.value === 'number' ? row.value : DEFAULT_IDLE_MINUTES;
  }

  async setIdleMinutes(minutes: number): Promise<void> {
    const clamped = Math.min(Math.max(Math.round(minutes), 1), 240);
    await this.db().settings.put({ key: SETTINGS_IDLE, value: clamped });
  }

  /** Locks if there has been no activity for the idle timeout. Returns true if it locked. */
  async lockIfIdle(): Promise<boolean> {
    if ((await this.status()) !== 'unlocked') return false;
    const last = (await this.session.get(SESSION_ACTIVITY))[SESSION_ACTIVITY] as number | undefined;
    const limit = (await this.idleMinutes()) * 60_000;
    if (last === undefined || this.now() - last >= limit) {
      await this.lock();
      return true;
    }
    return false;
  }

  /**
   * Removes the vault key metadata. Only used by "Delete all local data",
   * which also clears every store in the same operation.
   */
  async destroy(): Promise<void> {
    await this.lock();
    await this.session.remove(SESSION_FAILURES);
    await this.db().settings.delete(SETTINGS_VAULT);
  }

  private async requireMeta(): Promise<VaultMeta> {
    const meta = await this.meta();
    if (!meta) throw new VaultError('NOT_INITIALIZED', 'No vault has been created yet.');
    if (meta.formatVersion !== VAULT_FORMAT_VERSION) {
      throw new VaultError('UNSUPPORTED_VERSION', 'This vault was created by a newer version of ARGES.');
    }
    if (meta.kdf.iterations < KDF_MIN_ITERATIONS) {
      throw new VaultError('UNSUPPORTED_VERSION', 'The vault key settings are weaker than this version allows.');
    }
    return meta;
  }

  private async failures(): Promise<Failures> {
    const f = (await this.session.get(SESSION_FAILURES))[SESSION_FAILURES] as Failures | undefined;
    return f ?? { count: 0, last: 0 };
  }

  private async holdKey(raw: Uint8Array<ArrayBuffer>): Promise<void> {
    const encoded = toBase64(raw);
    await this.session.set({ [SESSION_KEY]: encoded, [SESSION_ACTIVITY]: this.now() });
    this.key = await importRawKey(raw, false);
    this.keyFingerprint = encoded;
  }
}

let sharedVault: Vault | undefined;
export function getVault(): Vault {
  sharedVault ??= new Vault();
  return sharedVault;
}
export function setVault(v: Vault | undefined): void {
  sharedVault = v;
}

export const VAULT_SESSION_KEY = SESSION_KEY;
