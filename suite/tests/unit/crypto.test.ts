import { describe, expect, it } from 'vitest';
import { decryptBytes, deriveKey, encryptBytes, generateDataKey, newKdfParams, openJson, sealJson, KDF_DEFAULT_ITERATIONS } from '../../src/security/crypto';
import { utf8 } from '../../src/lib/encoding';

describe('crypto primitives', () => {
  it('uses a 600k-iteration PBKDF2 default with a random 16-byte salt', () => {
    const a = newKdfParams();
    const b = newKdfParams();
    expect(a.iterations).toBe(KDF_DEFAULT_ITERATIONS);
    expect(KDF_DEFAULT_ITERATIONS).toBeGreaterThanOrEqual(600_000);
    expect(a.salt).toHaveLength(16);
    expect(a.salt).not.toEqual(b.salt);
  });

  it('round-trips JSON and uses a unique IV per encryption', async () => {
    const key = await generateDataKey();
    const one = await sealJson(key, { name: 'Test' });
    const two = await sealJson(key, { name: 'Test' });
    expect(one.iv).not.toEqual(two.iv);
    expect(one.ct).not.toEqual(two.ct);
    expect(await openJson(key, one)).toEqual({ name: 'Test' });
  });

  it('rejects tampered ciphertext and wrong additional data', async () => {
    const key = await generateDataKey();
    const box = await encryptBytes(key, utf8.encode('secret'), utf8.encode('row-a'));
    await expect(decryptBytes(key, box, utf8.encode('row-b'))).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
    const tampered = { ...box, ct: box.ct.slice() };
    tampered.ct[0]! ^= 1;
    await expect(decryptBytes(key, tampered, utf8.encode('row-a'))).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
  });

  it('derives the same key from the same passphrase and salt only', async () => {
    const params = newKdfParams(100_000);
    const k1 = await deriveKey('a passphrase here', params);
    const k2 = await deriveKey('a passphrase here', params);
    const box = await encryptBytes(k1, utf8.encode('x'));
    expect(utf8.decode(await decryptBytes(k2, box))).toBe('x');
    const k3 = await deriveKey('a passphrase here', newKdfParams(100_000));
    await expect(decryptBytes(k3, box)).rejects.toThrow();
  });
});
