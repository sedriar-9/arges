/**
 * Sealing helpers shared by every repository. A row's sensitive fields are
 * JSON-encoded and encrypted into `row.sealed`, bound to `<store>:<id>` as
 * additional authenticated data so a box cannot be moved to another row.
 */
import { openJson, sealJson, type SealedBox } from '../security/crypto';
import { utf8 } from '../lib/encoding';

export function rowAad(store: string, id: string): Uint8Array<ArrayBuffer> {
  return utf8.encode(`arges:${store}:${id}`);
}

export function seal(key: CryptoKey, store: string, id: string, data: unknown): Promise<SealedBox> {
  return sealJson(key, data, rowAad(store, id));
}

export function unseal<T>(key: CryptoKey, store: string, id: string, box: SealedBox): Promise<T> {
  return openJson<T>(key, box, rowAad(store, id));
}
