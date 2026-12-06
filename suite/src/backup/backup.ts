/**
 * Encrypted, versioned backups (§7).
 *
 * File = JSON envelope (plaintext header) + AES-GCM ciphertext of a gzip'd
 * JSON payload. The header carries only format/version info, KDF parameters,
 * IV and a SHA-256 checksum of the ciphertext, so a damaged file is reported
 * as damaged rather than as a wrong passphrase. The backup passphrase is
 * separate from the vault passphrase (it may be the same text).
 *
 * The payload is a logical export: rows are decrypted with the vault key and
 * re-encrypted as a whole with the backup key. Restoring re-seals every row
 * with the current vault key, so a backup can be restored into a new vault
 * on another computer.
 */
import { z } from 'zod';
import { fromBase64, nowIso, randomBytes, sha256Hex, toBase64, utf8 } from '../lib/encoding';
import {
  CryptoError,
  KDF_DEFAULT_ITERATIONS,
  KDF_MIN_ITERATIONS,
  decryptBytes,
  deriveKey,
  encryptBytes,
  newKdfParams,
  type SealedBox,
} from '../security/crypto';
import { checkPassphrase, getVault, type Vault } from '../security/vault';
import { getDb, type ArgesDb } from '../repositories/db';
import { ALL_STORES, CURRENT_SCHEMA_VERSION } from '../repositories/schema';
import { seal, unseal } from '../repositories/sealed';
import { logActivity } from '../repositories/activity';
import { stableStringify } from '../lib/stable';
import { selectClient } from '../state/selection';

export const BACKUP_FORMAT = 'arges-backup';
export const BACKUP_FORMAT_VERSION = 1;
const BACKUP_AAD = utf8.encode('arges-backup-v1');

/** Stores that are not backed up: transient job state. Vault metadata is skipped separately. */
const EXCLUDED_STORES = new Set(['jobs']);
/**
 * Settings never put in a backup: the vault's own key material, and the Relay
 * sign-in (a credential for another server; after a restore the user signs
 * in to Relay again).
 */
const EXCLUDED_SETTINGS = new Set(['vault', 'relay.connection']);
/** The mailbox directory: maps mailbox address ↔ mailLinks.accountRef. Merged on restore, never skipped. */
const MAIL_ACCOUNTS = 'mail.accounts';
type MailAccountEntry = { ref: string; email: string };
export const BACKUP_STORES = ALL_STORES.filter((s) => !EXCLUDED_STORES.has(s));

const EnvelopeSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  formatVersion: z.number().int(),
  createdAt: z.string(),
  appVersion: z.string(),
  schemaVersion: z.number().int().positive(),
  kdf: z.object({
    name: z.literal('PBKDF2'),
    hash: z.literal('SHA-256'),
    iterations: z.number().int(),
    salt: z.string(),
  }),
  iv: z.string(),
  checksum: z.object({ algorithm: z.literal('SHA-256'), value: z.string().regex(/^[0-9a-f]{64}$/) }),
  ciphertext: z.string(),
});
export type BackupEnvelope = z.infer<typeof EnvelopeSchema>;

const PlainRowSchema = z.looseObject({
  id: z.string().optional(),
  key: z.string().optional(),
  data: z.unknown().optional(),
  blob: z.string().optional(),
  sealedData: z.unknown().optional(),
});
type PlainRow = z.infer<typeof PlainRowSchema>;

const PayloadSchema = z.object({
  manifest: z.object({
    createdAt: z.string(),
    schemaVersion: z.number().int(),
    counts: z.record(z.string(), z.number().int().nonnegative()),
  }),
  stores: z.record(z.string(), z.array(PlainRowSchema)),
});
export type BackupPayload = z.infer<typeof PayloadSchema>;

export class BackupError extends Error {
  constructor(
    public code: 'NOT_A_BACKUP' | 'CORRUPT' | 'WRONG_PASSPHRASE' | 'NEWER_VERSION' | 'WEAK_PASSPHRASE' | 'INVALID_CONTENT',
    message: string,
  ) {
    super(message);
    this.name = 'BackupError';
  }
}

// ---------- compression ----------

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
const gzip = (b: Uint8Array<ArrayBuffer>) => pipe(b, new CompressionStream('gzip'));
const gunzip = (b: Uint8Array<ArrayBuffer>) => pipe(b, new DecompressionStream('gzip'));

// ---------- export ----------

const blobAad = (store: string, id: string) => utf8.encode(`arges:${store}:${id}:blob`);

async function exportRow(key: CryptoKey, store: string, row: Record<string, unknown>): Promise<PlainRow> {
  const { sealed, sealedBlob, ...rest } = row as { sealed?: SealedBox; sealedBlob?: SealedBox; id: string };
  const plain: PlainRow = { ...rest };
  if (sealed) plain.data = await unseal(key, store, rest.id, sealed);
  if (sealedBlob) plain.blob = toBase64(await decryptBytes(key, sealedBlob, blobAad(store, rest.id)));
  return plain;
}

/**
 * Settings are plain `{ key, value }`, except values stored as `{ sealed }`
 * (sealed with AAD `arges:settings:<key>`). Those are opened for the backup
 * and marked `sealedData`, so a restore can seal them with the new vault key.
 */
async function exportSetting(key: CryptoKey, row: Record<string, unknown>): Promise<PlainRow> {
  const k = String(row.key);
  const box = (row.value as { sealed?: SealedBox } | null | undefined)?.sealed;
  if (box && typeof row.value === 'object' && Object.keys(row.value as object).length === 1) {
    return { key: k, sealedData: await unseal(key, 'settings', k, box) };
  }
  return { key: k, data: row.value };
}

async function importRow(key: CryptoKey, store: string, plain: PlainRow): Promise<Record<string, unknown>> {
  const { data, blob, ...rest } = plain;
  const row: Record<string, unknown> = { ...rest };
  if (store === 'settings') {
    const { sealedData, ...r } = row;
    if (sealedData !== undefined) r.value = { sealed: await seal(key, 'settings', String(r.key), sealedData) };
    else if (data !== undefined) r.value = data;
    return r;
  }
  const id = String(rest.id);
  if (data !== undefined) row.sealed = await seal(key, store, id, data);
  if (blob !== undefined) row.sealedBlob = await encryptBytes(key, fromBase64(blob), blobAad(store, id));
  return row;
}

export async function collectPayload(db: ArgesDb, vault: Vault): Promise<BackupPayload> {
  const key = await vault.getKey();
  const stores: Record<string, PlainRow[]> = {};
  const counts: Record<string, number> = {};
  for (const store of BACKUP_STORES) {
    let rows = (await db.table(store).toArray()) as Record<string, unknown>[];
    if (store === 'settings') {
      rows = rows.filter((r) => !EXCLUDED_SETTINGS.has(String(r.key)));
      stores[store] = await Promise.all(rows.map((r) => exportSetting(key, r)));
    } else {
      stores[store] = await Promise.all(rows.map((r) => exportRow(key, store, r)));
    }
    counts[store] = stores[store]!.length;
  }
  return { manifest: { createdAt: nowIso(), schemaVersion: CURRENT_SCHEMA_VERSION, counts }, stores };
}

export async function createBackup(
  passphrase: string,
  opts: { db?: ArgesDb; vault?: Vault; iterations?: number; appVersion?: string } = {},
): Promise<string> {
  const problem = checkPassphrase(passphrase);
  if (problem) throw new BackupError('WEAK_PASSPHRASE', problem);
  const db = opts.db ?? getDb();
  const vault = opts.vault ?? getVault();
  const payload = await collectPayload(db, vault);
  const compressed = await gzip(utf8.encode(JSON.stringify(payload)));
  const kdf = newKdfParams(opts.iterations ?? KDF_DEFAULT_ITERATIONS);
  const box = await encryptBytes(await deriveKey(passphrase, kdf), compressed, BACKUP_AAD);
  const envelope: BackupEnvelope = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: payload.manifest.createdAt,
    appVersion: opts.appVersion ?? appVersion(),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: kdf.iterations, salt: toBase64(kdf.salt) },
    iv: toBase64(box.iv),
    checksum: { algorithm: 'SHA-256', value: await sha256Hex(box.ct) },
    ciphertext: toBase64(box.ct),
  };
  await logActivity(db, 'backup', 'export', '');
  return JSON.stringify(envelope);
}

// ---------- read / verify ----------

export function parseEnvelope(text: string): BackupEnvelope {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupError('NOT_A_BACKUP', 'This file is not an ARGES backup.');
  }
  const res = EnvelopeSchema.safeParse(raw);
  if (!res.success) {
    const fmt = (raw as { format?: unknown } | null)?.format;
    throw new BackupError(fmt === BACKUP_FORMAT ? 'CORRUPT' : 'NOT_A_BACKUP', fmt === BACKUP_FORMAT ? 'The backup file is damaged.' : 'This file is not an ARGES backup.');
  }
  const env = res.data;
  if (env.formatVersion > BACKUP_FORMAT_VERSION || env.schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new BackupError('NEWER_VERSION', 'This backup was made by a newer version of ARGES. Update the extension first.');
  }
  if (env.kdf.iterations < KDF_MIN_ITERATIONS) throw new BackupError('CORRUPT', 'The backup key settings are not valid.');
  return env;
}

/** Verifies the checksum and decrypts. Throws CORRUPT or WRONG_PASSPHRASE. */
export async function readBackup(text: string, passphrase: string): Promise<BackupPayload> {
  const env = parseEnvelope(text);
  let ct: Uint8Array<ArrayBuffer>, iv: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>;
  try {
    ct = fromBase64(env.ciphertext);
    iv = fromBase64(env.iv);
    salt = fromBase64(env.kdf.salt);
  } catch {
    throw new BackupError('CORRUPT', 'The backup file is damaged.');
  }
  if ((await sha256Hex(ct)) !== env.checksum.value) throw new BackupError('CORRUPT', 'The backup file is damaged (checksum mismatch).');
  let compressed: Uint8Array<ArrayBuffer>;
  try {
    const key = await deriveKey(passphrase, { name: 'PBKDF2', hash: 'SHA-256', iterations: env.kdf.iterations, salt });
    compressed = await decryptBytes(key, { v: 1, iv, ct }, BACKUP_AAD);
  } catch (e) {
    if (e instanceof CryptoError) throw new BackupError('WRONG_PASSPHRASE', 'That backup passphrase is not correct.');
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8.decode(await gunzip(compressed)));
  } catch {
    throw new BackupError('INVALID_CONTENT', 'The backup content could not be read.');
  }
  const res = PayloadSchema.safeParse(parsed);
  if (!res.success) throw new BackupError('INVALID_CONTENT', 'The backup content is not valid.');
  for (const store of Object.keys(res.data.stores)) {
    if (!BACKUP_STORES.includes(store)) throw new BackupError('INVALID_CONTENT', `Unknown data type "${store}" in backup.`);
  }
  return upgradePayload(res.data);
}

/** Applies the same data changes as the IndexedDB migrations to an older payload. */
export function upgradePayload(payload: BackupPayload): BackupPayload {
  if (payload.manifest.schemaVersion < 2) {
    for (const t of payload.stores.tasks ?? []) {
      if (!t.status) t.status = 'open';
    }
  }
  return payload;
}

// ---------- restore ----------

export interface StorePreview {
  incoming: number;
  added: number;
  identical: number;
  conflicts: number;
}
export type RestorePreview = Record<string, StorePreview>;
export type ConflictPolicy = 'skip' | 'replace';

function pk(store: string, row: PlainRow): string {
  return String(store === 'settings' ? row.key : row.id);
}

export async function previewRestore(payload: BackupPayload, opts: { db?: ArgesDb; vault?: Vault } = {}): Promise<RestorePreview> {
  const db = opts.db ?? getDb();
  const vault = opts.vault ?? getVault();
  const key = await vault.getKey();
  const out: RestorePreview = {};
  for (const [store, rows] of Object.entries(payload.stores)) {
    const p: StorePreview = { incoming: rows.length, added: 0, identical: 0, conflicts: 0 };
    for (const row of rows) {
      const existing = (await db.table(store).get(pk(store, row))) as Record<string, unknown> | undefined;
      if (!existing) p.added++;
      else {
        const mine = store === 'settings' ? await exportSetting(key, existing) : await exportRow(key, store, existing);
        if (stableStringify(mine) === stableStringify(row)) p.identical++;
        else p.conflicts++;
      }
    }
    out[store] = p;
  }
  return out;
}

/**
 * Writes the backup into the database in one transaction: either every row is
 * written or none is. Rows with an ID that already exists are skipped or
 * replaced according to `onConflict`.
 */
export async function applyRestore(
  payload: BackupPayload,
  onConflict: ConflictPolicy,
  opts: { db?: ArgesDb; vault?: Vault } = {},
): Promise<{ written: number; skipped: number }> {
  const db = opts.db ?? getDb();
  const vault = opts.vault ?? getVault();
  const key = await vault.getKey();
  payload = await mergeMailDirectory(payload, db, key);
  // Encrypt before the transaction: IndexedDB transactions auto-commit when
  // they wait on non-IndexedDB promises such as Web Crypto.
  const prepared: Record<string, Record<string, unknown>[]> = {};
  for (const [store, rows] of Object.entries(payload.stores)) {
    prepared[store] = await Promise.all(
      rows.filter((r) => !(store === 'settings' && EXCLUDED_SETTINGS.has(String(r.key)))).map((r) => importRow(key, store, r)),
    );
  }
  let written = 0;
  let skipped = 0;
  const tables = Object.keys(prepared).map((s) => db.table(s));
  await db.transaction('rw', tables, async () => {
    for (const [store, rows] of Object.entries(prepared)) {
      const table = db.table(store);
      for (const row of rows) {
        const id = String(store === 'settings' ? row.key : row.id);
        // The mailbox directory was merged above, so it is always written.
        const always = store === 'settings' && id === MAIL_ACCOUNTS;
        if (!always && onConflict === 'skip' && (await table.get(id))) {
          skipped++;
          continue;
        }
        // One copy per mailbox + message: an email already saved here under another id is kept as it is.
        if (store === 'mailLinks') {
          const same = (await table.where('[accountRef+messageRef]').equals([row.accountRef as string, row.messageRef as string]).first()) as { id: string } | undefined;
          if (same && same.id !== id) {
            skipped++;
            continue;
          }
        }
        await table.put(row);
        written++;
      }
    }
  });
  await logActivity(db, 'backup', 'restore', '');
  return { written, skipped };
}

/**
 * Mailbox references are random per install. Before restoring, merge the
 * backup's mailbox directory into this one: a mailbox known here keeps its
 * local reference and the backup's emails are moved onto it; new mailboxes
 * keep their reference from the backup. Without this, a restored email could
 * be stored twice or lose its mailbox.
 */
async function mergeMailDirectory(payload: BackupPayload, db: ArgesDb, key: CryptoKey): Promise<BackupPayload> {
  const settings = payload.stores.settings ?? [];
  const incoming = settings.find((r) => r.key === MAIL_ACCOUNTS);
  const theirs = (incoming?.sealedData as MailAccountEntry[] | undefined) ?? [];
  if (!theirs.length) return payload;
  const row = await db.settings.get(MAIL_ACCOUNTS);
  const box = (row?.value as { sealed?: SealedBox } | undefined)?.sealed;
  const mine = box ? await unseal<MailAccountEntry[]>(key, 'settings', MAIL_ACCOUNTS, box) : [];
  const byEmail = new Map(mine.map((a) => [a.email, a.ref]));
  const usedRefs = new Set(mine.map((a) => a.ref));
  const remap = new Map<string, string>();
  const merged = [...mine];
  for (const a of theirs) {
    const local = byEmail.get(a.email);
    if (local) {
      if (local !== a.ref) remap.set(a.ref, local);
    } else {
      // A reference already used here for another mailbox (practically never) gets a fresh one.
      const ref = usedRefs.has(a.ref) ? `acc_${[...randomBytes(8)].map((b) => b.toString(16).padStart(2, '0')).join('')}` : a.ref;
      if (ref !== a.ref) remap.set(a.ref, ref);
      merged.push({ ref, email: a.email });
      byEmail.set(a.email, ref);
      usedRefs.add(ref);
    }
  }
  const mail = (payload.stores.mailLinks ?? []).map((r) => (remap.has(String(r.accountRef)) ? { ...r, accountRef: remap.get(String(r.accountRef)) } : r));
  return {
    ...payload,
    stores: {
      ...payload.stores,
      settings: settings.map((r) => (r.key === MAIL_ACCOUNTS ? { key: MAIL_ACCOUNTS, sealedData: merged } : r)),
      ...(payload.stores.mailLinks ? { mailLinks: mail } : {}),
    },
  };
}

function appVersion(): string {
  try {
    return (globalThis as { chrome?: { runtime?: { getManifest?: () => { version: string } } } }).chrome?.runtime?.getManifest?.().version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Removes every local record and the vault itself (§10 "remove all local records"). */
export async function wipeAllData(opts: { db?: ArgesDb; vault?: Vault } = {}): Promise<void> {
  const db = opts.db ?? getDb();
  const vault = opts.vault ?? getVault();
  await db.transaction('rw', db.tables, async () => {
    for (const t of db.tables) await t.clear();
  });
  await vault.destroy();
  await selectClient(null);
}
