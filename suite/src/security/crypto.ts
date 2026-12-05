/**
 * Cryptographic primitives for the local vault. Web Crypto only; no custom
 * algorithms. See docs/privacy/encryption.md for the design.
 *
 * - KDF: PBKDF2-HMAC-SHA256 with a random 16-byte salt. Default 600,000
 *   iterations (OWASP Password Storage Cheat Sheet recommendation). The
 *   parameters are stored with the vault so they can be raised later.
 * - Data key: random AES-256-GCM key, wrapped (AES-GCM) by the passphrase key.
 * - Every encryption uses a fresh random 96-bit IV.
 */
import { randomBytes } from '../lib/encoding';

export const KDF_DEFAULT_ITERATIONS = 600_000;
/** Lowest iteration count the app will accept when reading stored metadata. */
export const KDF_MIN_ITERATIONS = 100_000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;

export interface KdfParams {
  name: 'PBKDF2';
  hash: 'SHA-256';
  iterations: number;
  /** Raw salt bytes. */
  salt: Uint8Array<ArrayBuffer>;
}

/** An encrypted value as stored in IndexedDB (structured-clone friendly). */
export interface SealedBox {
  /** Format version of the box, for future algorithm changes. */
  v: 1;
  iv: Uint8Array<ArrayBuffer>;
  ct: Uint8Array<ArrayBuffer>;
}

export class CryptoError extends Error {
  constructor(
    public code: 'WRONG_PASSPHRASE' | 'DECRYPT_FAILED' | 'BAD_PARAMS',
    message: string,
  ) {
    super(message);
    this.name = 'CryptoError';
  }
}

export function newKdfParams(iterations = KDF_DEFAULT_ITERATIONS): KdfParams {
  return { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: randomBytes(SALT_BYTES) };
}

/** Derives a non-extractable AES-GCM key-wrapping key from a passphrase. */
export async function deriveKey(passphrase: string, params: KdfParams): Promise<CryptoKey> {
  if (params.name !== 'PBKDF2' || params.hash !== 'SHA-256' || params.salt.length < SALT_BYTES) {
    throw new CryptoError('BAD_PARAMS', 'Unsupported key derivation parameters.');
  }
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: params.salt, iterations: params.iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Generates a random data-encryption key. Extractable only so it can be wrapped. */
export async function generateDataKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function exportRawKey(key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', key));
}

export async function importRawKey(raw: Uint8Array<ArrayBuffer>, extractable = false): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, extractable, ['encrypt', 'decrypt']);
}

export async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array<ArrayBuffer>,
  aad?: Uint8Array<ArrayBuffer>,
): Promise<SealedBox> {
  const iv = randomBytes(IV_BYTES);
  const ct = await crypto.subtle.encrypt(
    aad ? { name: 'AES-GCM', iv, additionalData: aad } : { name: 'AES-GCM', iv },
    key,
    plaintext,
  );
  return { v: 1, iv, ct: new Uint8Array(ct) };
}

export async function decryptBytes(
  key: CryptoKey,
  box: SealedBox,
  aad?: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  if (box.v !== 1) throw new CryptoError('BAD_PARAMS', `Unknown sealed box version ${String(box.v)}.`);
  try {
    const pt = await crypto.subtle.decrypt(
      aad ? { name: 'AES-GCM', iv: box.iv, additionalData: aad } : { name: 'AES-GCM', iv: box.iv },
      key,
      box.ct,
    );
    return new Uint8Array(pt);
  } catch {
    throw new CryptoError('DECRYPT_FAILED', 'The data could not be decrypted.');
  }
}

export async function sealJson(key: CryptoKey, value: unknown, aad?: Uint8Array<ArrayBuffer>): Promise<SealedBox> {
  return encryptBytes(key, new TextEncoder().encode(JSON.stringify(value)) as Uint8Array<ArrayBuffer>, aad);
}

export async function openJson<T = unknown>(key: CryptoKey, box: SealedBox, aad?: Uint8Array<ArrayBuffer>): Promise<T> {
  const bytes = await decryptBytes(key, box, aad);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}
