# Privacy

This page describes what ARGES Agency Suite does with data. It can be used as
the basis of a privacy policy or a Chrome Web Store privacy disclosure, after
the agency has checked it against the laws and contracts that apply to it
(spec §7). It is not legal advice.

## In one paragraph

ARGES keeps client records on the computer where it is installed, encrypted
with a passphrase only the user knows. It has no ARGES server, no account, no
analytics and no telemetry, and it loads no code from the internet. Data
leaves the computer only when the user does something that sends it: filling a
form on a website, inserting a draft into Gmail or WhatsApp Web, saving a file
or backup, or (optionally) connecting the agency's own Relay server.

## What is stored, and where

| Data | Where | Protection |
|---|---|---|
| Clients, cases, tasks, notes | IndexedDB in this Chrome profile | Sensitive fields encrypted (AES-256-GCM, key from the vault passphrase, PBKDF2-SHA-256 600,000 rounds). See [encryption.md](encryption.md). |
| Documents and extracted values (DocReady, SmartCopy OCR) | IndexedDB | File contents and values encrypted. OCR runs on the computer with bundled engine and language files. |
| Form templates (SheetFlow), reply templates (ReplyFlow) | IndexedDB | Not encrypted: they hold page structure and agency wording, never client values. |
| DeskFlow links, PortalWatch rules and changes, ProcessBook guides and redacted screenshots | IndexedDB | Encrypted. Sign-in tokens are removed from saved links; only redacted screenshots are stored. |
| Saved emails (Relay) | IndexedDB | Encrypted: mailbox, sender, subject and any text the user chose to keep. Only a random mailbox id and a hash of the message id are visible. |
| Relay sign-in | IndexedDB | Encrypted. The Relay password is never stored. Not included in backups. |
| The unlocked key | `chrome.storage.session` (memory) | Cleared on lock, idle timeout, Chrome restart or extension update. |
| Selected client and case ids, theme | `chrome.storage.session` / `chrome.storage.local` | Ids and preferences only, no client data. |

The exact list of fields stored without encryption, and why, is in
[visible-indexes.md](visible-indexes.md).

## What leaves the computer, and only when

| When the user… | What is sent | To |
|---|---|---|
| Fills a form (SheetFlow Fill) | The values they ticked in the preview | That website, in that tab |
| Inserts a draft (ReplyFlow) | The reviewed draft text | The open Gmail or WhatsApp Web compose box. ARGES never sends it. |
| Connects Relay and refreshes | The Relay password once at sign-in; then the sign-in token and requests for message details | The Relay server the user typed (the agency's own) |
| Exports a backup, ZIP, report or guide | The chosen records | A file the user saves |
| Opens a saved link or "Open in Gmail" | The address | That website |

ARGES reads web pages only on explicit actions: Scan/Check (form structure),
Save email (the open Gmail conversation), Record (clicks and page changes in
one tab, never typed values), Pick area and PortalWatch checks (the text of one
chosen area on pages already open). It never reads passwords, cookies, session
tokens or the clipboard history, and never submits a form or sends a message.

## Retention and deletion

* **Delete all local data** (Local storage & backup) removes every record and
  the vault. Uninstalling the extension or deleting the Chrome profile also
  removes it.
* Deleting a client deletes everything linked to it (cases, tasks, documents,
  checks, workspaces, watch rules and changes, linked emails).
* Emails never linked to a client are removed after the period chosen on the
  Relay page (7, 30, 90 or 365 days; 30 by default).
* PortalWatch keeps the last 20 changes per rule. The activity log keeps the
  last 5,000 entries and holds no client data (module, action, record id,
  time).
* Backups are files the user keeps; ARGES cannot delete them.

## Permissions

Every Chrome permission and why it is needed: [../permissions/README.md](../permissions/README.md).
Website access is optional and granted per site by the user.

## Chrome Web Store disclosure (draft)

* Single purpose: a workspace for agency staff to manage client cases and
  prepare applications in the browser.
* Data handled: personally identifiable information, personal communications
  (emails the user saves), website content (forms the user fills, pages the
  user watches). Used only for the user-facing features above.
* Not sold or transferred to third parties; not used for advertising,
  creditworthiness or lending; no remote code.
* Verify the store's current questions and policies at publish time.

## Agency responsibilities

The agency decides what client data to keep and for how long, obtains any
consent its clients must give, and keeps its computers and Chrome profiles
secure. Local encryption does not protect against malware on the computer, a
person using an unlocked session, or a forgotten passphrase (there is no
recovery).
