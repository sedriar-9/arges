# Plaintext (visible) fields

Everything not listed here is inside the encrypted `sealed` box of its record.
Keep this list in sync with `src/repositories/schema.ts` and `src/repositories/db.ts`.

| Store | Plaintext fields | Why |
|---|---|---|
| clients | `id`, `externalId`, `status`, `createdAt`, `updatedAt`, `source` | Unique agency ID lookup; counts of active clients; demo marker. Names, contact details and notes are sealed. |
| cases | `id`, `clientId`, `status`, `deadline` (date), `portalOrigin`, timestamps, `source` | Open-case counts, deadline ordering, offering the case on its portal's site. Only the origin is kept (e.g. `https://apply.example.edu`), never the full URL. Institution, reference, checklist and notes are sealed. |
| tasks | `id`, `clientId`, `caseId`, `dueAt`, `status`, timestamps, `source` | Due-today counts. Title and notes are sealed. |
| imports | `id`, `state`, `createdAt`, `counts` (rows created/merged/skipped), `mappingId` | Recent-imports list. The file name and created client IDs are sealed. Imported files themselves are never stored. |
| activity | `module`, `action`, `entityId`, `outcome`, `timestamp` | Contains no client data by design. |
| settings | `key`, `value` | Vault metadata (wrapped key, KDF params) and non-sensitive preferences, including `docready.checklists` (checklist templates: institution, required categories, naming pattern, formats, limits; no client data) and `replyflow.settings` (agency name and the user's own name for signatures). |
| fieldTemplates | `id`, `origin`, `pathPattern`, `version`, `mappings` (page selector, page label, target field name such as `birthDate`, date format), `verifiedAt`, timestamps | Site templates must be found by origin before the vault data is used, and they are shared by every client. They hold no client values and no client IDs, but they do show which portals the agency has taught ARGES. |
| checks | `id`, `clientId`, `caseId`, `ruleVersion`, `createdAt` | Listing a client's DocMatch checks. Results, compared values, the form page address and manual resolutions with reasons are sealed. |
| documents | `id`, `clientId`, `caseId`, `category` (passport, transcript, …), `createdAt`, `source` | DocReady lists and checklist status. File name, export name, type, size, page count, SHA-256, signature flag and derivation history are sealed. The `sha256` index exists in the schema but is not written in plaintext; duplicates are found after decryption. |
| documentBlobs | `id`, `clientId` | The file bytes themselves, sealed as one box per document (AAD `arges:documentBlobs:<id>:blob`). Kept apart from `documents` so a list never loads file contents. Deleting a client deletes these too. |
| extractedFields | `id`, `clientId`, `documentId`, `fieldKey` (e.g. `passportNumber`), `reviewState` (needs_review, verified, accepted) | Which OCR values still need review. The values read, confidence and the document name are sealed. |
| workspaces | `id`, `clientId`, `caseId`, `archived`, `updatedAt` | DeskFlow lists. Workspace name, links (address, title, category), notes, status note and last-opened time are sealed. Links are saved with sign-in tokens, session ids and passwords removed unless the user reviewed and kept them. |
| replyTemplates | `id`, `title`, `category`, `version`, `subject`, `body`, `updatedAt`, `history` (last 10 versions), `builtIn` | Agency wording with `{{variables}}`; holds no client data. Drafts written for clients are never stored. |
| watchRules | `id`, `clientId`, `caseId`, `origin`, `enabled`, `interval`, `lastChecked`, `nextEligibleAt`, `health` | Scheduling checks before anything is decrypted, and the rules table. The page address (tokens stripped), page area, name, ignore rules, baseline and last text are sealed. |
| watchEvents | `id`, `ruleId`, `observedAt`, `acknowledgedAt` | Counting unreviewed changes for the toolbar badge. The before/after text and suggested status are sealed. Only the last 20 per rule are kept. |
| sops | `id`, `version`, `updatedAt` | ProcessBook library order. Title, tags, owner, description and steps are sealed. Steps never contain typed values. |
| sopImages | `id`, `sopId` | Redacted screenshots, sealed as one box each (AAD `arges:sopImages:<id>:blob`). Unredacted captures are never stored. |
| mailLinks | `id`, `clientId`, `caseId` (empty until the user links it), `accountRef` (a random id for the mailbox, e.g. `acc_3f…`), `messageRef` (first 32 hex of SHA-256 of `gmail:<message id>`), `source` (gmail, relay, manual), `importedAt`, `linkState` (unlinked, linked) | Listing a client's email, one copy per mailbox + message (unique `[accountRef+messageRef]`), retention of unlinked mail and Relay disconnect, all without decrypting. Mailbox address, sender, recipients, subject, preview line, date, Gmail and Relay ids, read/handled ticks and any saved text are sealed. |
| jobs | `kind`, `state`, `progress`, `updatedAt` | Progress of long OCR/PDF/import work. |

Settings that hold Relay data are sealed inside their `value` (AAD
`arges:settings:<key>`): `mail.accounts` (mailbox address ↔ `accountRef`) and
`relay.connection` (server address, sign-in token, cursor, last sync and the
mailbox list Relay reports). `relay.retentionDays` is a plain number. The Relay
password is never stored.

Outside IndexedDB, `chrome.storage.session` (memory only, cleared when Chrome
closes) holds the selected client/case IDs, the unlocked vault key, and
`deskflow.live`: which open tab IDs and tab group belong to which workspace.
