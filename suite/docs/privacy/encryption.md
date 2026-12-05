# Vault encryption

## Keys

```
passphrase ──PBKDF2-HMAC-SHA-256, 600,000 rounds, random 16-byte salt──▶ key-encryption key (memory only)
random AES-256-GCM data key ──encrypted with the KEK (AES-GCM, AAD "arges-vault-key-v1")──▶ settings['vault']
```

* The data key is generated with Web Crypto and never leaves the device unencrypted.
* KDF parameters (algorithm, hash, iterations, salt) are stored with the vault so
  they can be raised later. The app refuses to unlock a vault whose stored
  iteration count is below 100,000.
* Changing the passphrase re-wraps the data key; records are not re-encrypted.
* There is no recovery. A forgotten passphrase means the data cannot be read.
* After 5 wrong passphrases, each further attempt waits 2 s, doubling up to 5 min.

## Records

Each record keeps its sensitive fields in one `sealed` box:
AES-256-GCM, a fresh random 96-bit IV per write, and additional authenticated
data `arges:<store>:<id>`, so a box copied onto another record fails to decrypt.
Only the fields listed in [visible-indexes.md](visible-indexes.md) are stored in
plaintext, because IndexedDB needs them for lookups and counts.

## While unlocked

The raw data key is placed in `chrome.storage.session`:

* in memory only, never written to disk;
* cleared when Chrome restarts or the extension reloads/updates;
* readable only by extension pages, not content scripts (Chrome's default
  `TRUSTED_CONTEXTS` access level, which ARGES never changes).

Each page imports it as a non-extractable `CryptoKey`. Locking (button, idle
timeout, or browser restart) removes it, and every open ARGES page returns to the
unlock screen. The service worker never needs the key in Phase 0.

## What this does not protect against

Malware or another person with access to the unlocked computer, a compromised
browser profile, or someone who knows the passphrase. Search over encrypted
fields works only while unlocked, by decrypting records in memory; there is no
encrypted full-text index.
