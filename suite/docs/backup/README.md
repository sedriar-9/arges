# Backups

**Export** (Local storage & backup page): requires the vault to be unlocked and
a backup passphrase (asked twice; may be the same as the vault passphrase).

File format (`*.arges.json`):

```json
{
  "format": "arges-backup", "formatVersion": 1,
  "createdAt": "…", "appVersion": "0.1.0", "schemaVersion": 2,
  "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "<b64>" },
  "iv": "<b64>",
  "checksum": { "algorithm": "SHA-256", "value": "<hex of ciphertext>" },
  "ciphertext": "<b64 AES-256-GCM of gzip(JSON payload)>"
}
```

The header holds no client data, not even record counts. The payload is a logical
export (records decrypted, then encrypted as a whole with the backup key) plus a
manifest of counts. Vault key metadata, transient job state and the Relay
sign-in (a credential for another server) are never included; after a restore,
connect Relay again. Settings that are stored encrypted (such as the saved
emails' mailbox directory) are opened for the backup and encrypted again with
the new vault's key on restore. The mailbox directory is merged with the one
already there, and an email already saved in this vault is never stored twice.

**Restore**: choose the file, enter its passphrase. The checksum is verified first
(damaged file vs wrong passphrase are reported separately); backups from a newer
app version are refused; older payloads are upgraded with the same rules as the
database migrations. A preview shows, per data type, how many records are new,
already identical, or different. For different records the user chooses to keep
the local version or replace it. The restore is one IndexedDB transaction: it is
written completely or not at all. Restored records are sealed with the current
vault key, so a backup can be restored into a new vault on another computer.

**Limits**: there is no sync. Restoring on two computers and editing both creates
two diverging copies; this is not team collaboration. Uninstalling the extension
or deleting the Chrome profile deletes the local vault.

**Delete all local data** removes every store and the vault key metadata in one
step, after typing DELETE. Exported backups and files are not affected and cannot
be recalled.
