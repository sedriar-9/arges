# ARGES Agency Suite
## Product specification & implementation blueprint
**Version:** 1.0 | **Platform:** Chrome desktop, Manifest V3 | **Model:** Local-first, free agency edition

## 1. Product vision
One installable extension with nine integrated tools for education, immigration, recruitment and other administrative agencies. Employees use a shared client workspace instead of repeatedly switching between spreadsheets, email, PDFs and portals. The free edition requires no new hosted database, paid AI, OCR service or subscription. Relay's existing server is an optional integration and is not covered by the zero-cost promise. No claim is made that the concept is unique or market-validated.

### Product decisions
- One extension, nine modules, one local database and shared navigation; not nine separately installed extensions.
- Desktop Chrome first; English first, localization-ready. Single-device/single-browser-profile data by default; no implied live team synchronization.
- Human review before applications, uploads or messages are submitted. Only authorized accounts and permitted sites; no CAPTCHA/OTP bypass, credential collection or automatic bulk submissions.
- Core functionality works offline except email, external sites and monitoring. No external AI needed. OCR and heuristics can be inaccurate; always show review states.

## 2. Exact interface layout
### 2.1 Full-page workspace
Open from toolbar popup via `chrome.runtime.getURL('app.html')`. Use this for tables, document processing and administration. Reference desktop viewport 1440 × 900 CSS px; responsive down to 768 px.

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ ARGES  Agency Suite       [Search clients, files, actions…]      [Help] [⚙]  │ 64px
├──────────────────┬───────────────────────────────────────────┬───────────────┤
│ WORKSPACE        │ Dashboard / Clients / …                   │ Today         │
│ Overview         │                                           │ 3 due tasks   │
│ Clients          │ [Active clients] [Open cases] [Due] [Inbox]│ Recent events │
│ Tasks            │                                           │ Quick actions │
│                  │ [Recent clients / selected module content]│               │
│ TOOLS            │                                           │               │
│ Relay            │                                           │               │
│ DocReady         │                                           │               │
│ SheetFlow        │                                           │               │
│ DocMatch         │                                           │               │
│ SmartCopy        │                                           │               │
│ ProcessBook      │                                           │               │
│ DeskFlow         │                                           │               │
│ PortalWatch      │                                           │               │
│ ReplyFlow        │                                           │               │
│                  │                                           │               │
│ Local storage    │                                           │               │
│ Backup / Settings│                                           │               │
└──────────────────┴───────────────────────────────────────────┴───────────────┘
    232px                  flexible (min 560px)                     288px
```
Right rail appears on overview/client detail only; modules use full available content width. Sidebar collapses to 64px below 1100px; right rail hides below 1200px. Below 768px use drawer navigation and stacked cards. Header stays sticky; main content scrolls independently.

### 2.2 Chrome side panel (on external websites)
Target 360–480px width (actual width controlled by Chrome/user). Header: logo, lock indicator, active domain, open workspace button. Client selector pinned at top: search name/ID, current client and case, clear selection. Tabs: **Fill | Copy | Check | Watch | Reply**. Bottom sticky action bar shows context-specific primary action and cancel/clear. Never inject sensitive information until an explicit user action and approved domain permission.

```text
ARGES                  [Open workspace] [Lock]
Current site: example.edu   [Grant access]
Client: [ST-0021 · Ahmed Rahman       v]
Case:   [University A application    v]
[ Fill ] [ Copy ] [ Check ] [ Watch ] [ Reply ]
------------------------------------------------
Detected form: Personal information
12 mapped · 2 need review
Full name     Ahmed Rahman         ✓
Date of birth 15 Jun 2003           ✓
Program       Select manually      !
[Preview changes]           [Fill selected]
------------------------------------------------
No automatic submission • Local processing
```

### 2.3 Toolbar popup (360 × 480px target)
Header brand and lock state; current client and site; 3×3 module shortcuts; recent client shortcut; buttons Open sidebar and Open workspace. Popup is a launcher, not a document editor. Keyboard shortcuts configurable via Chrome commands; avoid conflicts.

### 2.4 Visual system
- Light default, dark optional. Background #F6F8FB, surface #FFFFFF, text #152238, muted #64748B, border #E2E8F0, primary #2457E6, success #16794A, warning #A15C00, error #B42318. Dark uses accessible equivalents.
- Font: system UI; 14px body, 12px metadata, 16px section, 24px page title. Spacing 4/8/12/16/24/32px; 10px cards; 8px controls; 40px minimum standard control height. Keyboard navigation, focus rings, text labels alongside status colors, WCAG AA contrast target.
- Icons: mail, file-scan, table, shield-check, clipboard, book-open, panels-top-left, eye, messages-square. No stock illustrations in operational screens.
- Shared states: empty with CTA, loading/progress, offline, permission denied, no client selected, success, recoverable error, storage full, locked. Destructive actions require confirmation; undo where feasible.

## 3. Shared workspace and data flow
Overview cards count local active clients, open cases, tasks due and Relay unread count (only when connected). Recent activity table: time, client, module, action, result. Quick actions: New client, Import Excel, Prepare documents, Open current case. No misleading zero unread when disconnected.

Clients page: search, status/program/country filters, sortable columns ID, name, case count, next deadline, last activity; add/import/export/archive. Client details: Overview | Cases | Documents | Data | Communications | Tasks | Activity. Case detail holds institution, portal URL, reference, status (draft/in progress/submitted/awaiting/decided/closed), deadlines, checklist and notes. Multiple cases per client. Store original and normalized values separately. Client selection is shared across modules per tab/workspace; explicitly show client identity before sensitive actions. Switching clients clears previews and pending actions.

Example: import student via SheetFlow → extract passport via SmartCopy → prepare files in DocReady → open portal via DeskFlow → fill via SheetFlow → check via DocMatch → human submits → record receipt/status via PortalWatch → draft follow-up in ReplyFlow → correlate email via Relay. ProcessBook can document the workflow using synthetic data.

## 4. Module specifications
Each module has a full-page route, contextual side-panel action where applicable, common client selector, activity history, and permission/error states. Every preview is bound to client ID, case ID, tab ID, origin and a timestamp; invalidate on navigation or client change.

### 4.1 Relay — email workspace
**Route:** `/relay`; icon mail. Purpose: unify authorized agency email workflows, integrating the existing Relay project where available.
- Layout: left account list (search, connection status, unread count); center message table (sender, subject, account, date, client association); right message preview with Link to client, Open original, Create task, Draft reply. Filters: account, unread, client, unlinked; refresh and last successful sync.
- Free standalone mode: user opens supported Gmail pages and explicitly imports selected message metadata/text or opens saved account links; no claim that one extension can automatically access all independent Chrome profiles. No passwords, session tokens or browser cookie exports. Cross-profile isolation must be preserved.
- Optional existing Relay connector: explicit connection, account authorization, documented API contract, account/message IDs, cursor pagination, scoped access, disconnect. Existing server and its costs remain separate. Gmail API integration, if later used, requires appropriate OAuth scopes, consent and any applicable verification; not assumed free or approved.
- Client match: explicit reference ID/email matches, ambiguous matches shown for review; no silent linking. Deduplicate by provider/account/message ID. Store metadata by default; message bodies only on explicit import, retention configurable.
- Acceptance: disconnected state shows no false counts; account A links never open account B silently; reimport same message does not duplicate; employee confirms ambiguous links.

### 4.2 DocReady — document preparation
**Route:** `/documents`; icon file-scan. Layout: left client/case checklist; center upload/drop zone and file table; right file preview, category, naming rule and output settings. Table columns: original filename, category, pages, size, target filename, status.
- Import user-selected files/folders via picker (folder support where available). PDF/JPEG/PNG first; reject unsupported/encrypted files gracefully. Detect file type from content, not extension alone; enforce configurable file size/page limits.
- Classify by filename patterns and optional local OCR (passport, transcript, certificate, offer, photo, other); uncertain category requires manual selection. Checklist templates per institution: required categories, naming scheme, allowed formats, max bytes, optional page limits.
- Rename, reorder pages, merge, split, rotate, convert images to PDF, resize images; compression by optional rasterization with explicit quality warning, preserve original and signed PDFs; no guarantee any arbitrary PDF reaches target size. Show size/quality preview and failed requirements.
- Export selected files or ZIP plus manifest listing checklist, filenames and sizes. Never overwrite originals. File uploads to a portal are manual or explicitly user-assisted where permitted.
- Acceptance: a missing required category flags incomplete; same name gets safe unique suffix; corrupt PDF fails independently; export does not mutate source; ZIP includes only selected client files.

### 4.3 SheetFlow — spreadsheet to form
**Route:** `/sheetflow`; icon table. Layout: Import wizard (file → sheet → headers → map → validation → preview → commit), saved imports table, template manager. Side panel Fill shows detected fields, matched values, confidence/review and select boxes.
- CSV/XLSX import locally; preserve leading zeros (passport/phone), Unicode, blank values, date ambiguity; reject or flag formulas without cached values; no macro execution. Preview duplicate candidates, allow merge/skip/new; transactional commit and rollback on failure.
- Canonical mapping: `fullName`, `givenName`, `familyName`, `birthDate`, `nationality`, `passportNumber`, `passportExpiry`, `email`, `phone`, `address`, `education`, plus typed custom fields. Never guess name splitting or date format without confirmation.
- Scan visible standard inputs, selects, textareas using labels, aria attributes, autocomplete, name and stable identifiers. Rank deterministic matches; unknown fields remain untouched. Exclude password, hidden, OTP, CAPTCHA, payment and unsupported inputs. Custom controls/iframes require explicit supported adapters and permissions; no universal compatibility promise.
- Save site templates keyed by origin/path pattern, field selector, canonical field, transform and version. Teach mode: user selects field then canonical value; record mappings, not secrets or raw keystrokes. Detect structural drift and require remapping. Preview before fill; dispatch normal input/change events; verify resulting value; mark failures. Do not submit.
- Acceptance: preserve `00123`, review ambiguous date, fill only approved selected fields, never fill hidden/password fields, fail safely on page change, save and reuse validated mapping for another client.

### 4.4 DocMatch — consistency and readiness checker
**Route:** `/docmatch`; icon shield-check. Layout: left source selection (profile, selected document, current form); center comparison grid Field | profile | document | form | status; right issue detail and resolution. Actions Run check, Export report, Resolve manually.
- Rules: normalized whitespace/case, exact passport number, explicit date normalization, configurable expiry threshold, required documents, country/program-specific checklist supplied by agency. Do not assert official eligibility without verified rules. Preserve raw source and provenance.
- Result statuses: match, mismatch, missing, uncertain OCR, not checked. Severity configurable; no automatic alteration of originals or portal fields. Report links to source pages and rule version; mark overrides with reason.
- No authenticity, fraud or legal eligibility guarantee; OCR errors and transliteration differences require review. Expiry threshold is configurable, not universal visa law.
- Acceptance: conflicting DOB flagged; ambiguous OCR not labeled pass; absent source marked not checked; override persists reason and timestamp; report excludes unrelated clients.

### 4.5 SmartCopy — client data clipboard and local OCR
**Route:** `/smartcopy`; icon clipboard. Full page shows import image/PDF, source preview and extracted fields editor. Side panel shows grouped cards Personal, Passport, Contact, Education, Custom; copy buttons per field, search, pin favorite fields and format options.
- Tesseract.js packaged with local language assets; PDF.js render selected scanned pages; parse machine-readable passport zone when present, validate check digits where applicable. OCR processing in worker; progress/cancel; image orientation and manual crop. No remote AI, no external uploads. Low-confidence fields require review before profile commit.
- One-click copy, configurable date format, whitespace normalization; copy only on user gesture; mask passport number until reveal. No continuous clipboard reading/history, no promise to clear external OS clipboard reliably. Bulk copy only with explicit selected fields.
- Acceptance: offline OCR works with bundled language files; invalid MRZ checksum flagged; original values preserved; copying does not disclose another client's info; canceled job frees resources.

### 4.6 ProcessBook — illustrated SOP builder
**Route:** `/processbook`; icon book-open. Layout: left SOP library (tags, version, owner label); center step timeline with reorder/edit; right screenshot preview and redaction controls. Toolbar Record, Pause, Finish, Preview, Export.
- Explicit per-session recording on approved tab; record navigation and user-selected click targets with generic labels. Optional screenshot capture only on explicit consent; show preview and irreversible redaction before persistence/export. Default text-only mode; never record raw typed values, passwords, clipboard, OTP or hidden fields. Prefer synthetic demo accounts for training.
- Each step: title, instruction, optional sanitized screenshot, URL with sensitive query stripped, selector hint, timestamp, notes. Save drafts locally, duplicate/version SOP, export self-contained HTML/Markdown and sanitized images ZIP; print to PDF via browser optionally. No auto execution in MVP.
- Acceptance: pause stops recording; screenshot cancellation stores nothing; password fields excluded; redacted exports contain no underlying original image; SOP export/import round trip works.

### 4.7 DeskFlow — client browser workspaces
**Route:** `/deskflow`; icon panels-top-left. Layout: workspace grid with client, case, tab count and last opened; detail list of saved pages, groups, notes and tasks. Actions New workspace, Save selected tabs, Open group, Restore, Archive.
- Use Chrome tab groups within current profile; save user-selected URLs/titles, not browser sessions/cookies; strip sensitive URL tokens by default and require review for exception. Validate http/https links. Workspace contains ordered links and categories (portal, institution, mail, reference). Open only selected links; confirm large batches. Never close tabs with potentially unsaved forms automatically.
- Restore recreates tabs, not form content or logins. Track live tab IDs separately from durable links; reconcile on restart. Offer explicit manual status notes.
- Acceptance: restore correct client group, preserve unrelated tabs, archived workspace does not delete client, tokens not persisted by default, deleted tabs don't break saved links.

### 4.8 PortalWatch — authorized page status monitoring
**Route:** `/portalwatch`; icon eye. Layout: rules table Client | Portal | Watch target | Last value | Last checked | Next eligible | Health. Rule editor: URL, selector/visible text area, baseline, interval, notification toggle, pause, test. Side panel Watch: select visible region, preview normalized text, save rule.
- Local monitoring of already-open authorized pages via content script and DOM mutation observation/debounced snapshots. Optional scheduled checks only for supported public/permitted pages, subject to rate limits; no forced refresh of unsaved forms, no hidden mass login or appointment grabbing. Default 15-minute eligible checks, per-origin throttling/backoff; user can pause.
- Store normalized baseline/hash and limited change history. Ignore timestamp/noise by configurable rule. On changed status notify locally, link to case, propose status update for review. Show stale/paused/login required/selector missing separately from no change.
- Browser closed/offline/suspended means monitoring may stop; Chrome alarms not exact; no 24/7 SLA or guaranteed background authentication. Reconcile on next startup.
- Acceptance: meaningful change triggers one alert; unchanged snapshot doesn't duplicate; expired login marked unavailable; missing selector not mistaken for status; paused rule does not check.

### 4.9 ReplyFlow — template-based communication
**Route:** `/replyflow`; icon messages-square. Layout: left folders/templates; center editor subject/body and variables; right client preview, missing fields and rendered output. Side panel Reply: template selector, editable preview, Copy / Insert draft.
- Templates for missing documents, payment reminders, application submitted, interview notice, offer received, general follow-up. Variables e.g. `{{client.fullName}}`, `{{case.institution}}`, `{{case.deadline}}`, `{{case.missingDocuments}}`. Strict allowlisted template parser; no arbitrary JavaScript. Optional conditional blocks only predefined. Missing values visibly block insert until fixed or intentionally removed.
- Plain-text copy works broadly; supported Gmail/WhatsApp Web compose adapters insert draft only with user permission and review; no auto send or bulk unsolicited messaging. Store template versions and optionally communication metadata, not message bodies by default.
- Acceptance: missing deadline flagged; escaping prevents injection; selected client changes invalidate draft; insert does not send; unsupported compose offers copy fallback.

## 5. Shared data model
Use IndexedDB via Dexie, versioned migrations; chrome.storage.local for non-sensitive preferences and transient session metadata only. Large binaries stored as Blob records with size accounting; no plaintext sensitive content in logs. IDs UUID; timestamps ISO UTC; display local time.

| Store | Key fields / indexes |
|---|---|
| clients | id, externalId, displayName (or protected search index), status, encryptedPayload, createdAt, updatedAt |
| cases | id, clientId, institution, portalOrigin, status, deadline, encryptedPayload |
| documents | id, clientId, caseId, category, mime, size, sha256, encryptedBlob, sourceName, createdAt |
| extractedFields | id, clientId, documentId, fieldKey, encryptedValue, confidence, sourcePage, reviewState |
| imports | id, sourceName, counts, mappingId, state, createdAt |
| fieldTemplates | id, origin, pathPattern, version, mappings, verifiedAt |
| checks | id, clientId, caseId, ruleVersion, encryptedResults, createdAt |
| workspaces | id, clientId, caseId, encryptedLinks, updatedAt |
| watchRules | id, clientId, caseId, origin, selector, encryptedBaseline, interval, enabled, lastChecked, health |
| watchEvents | id, ruleId, encryptedChange, observedAt, acknowledgedAt |
| replyTemplates | id, title, category, version, subject, body |
| sops | id, title, version, sanitizedSteps, updatedAt |
| mailLinks | id, clientId, caseId, accountRef, messageRef, encryptedMetadata |
| tasks | id, clientId, caseId, title, dueAt, status |
| activity | id, module, action, entityId, outcome, timestamp (no client data in log text) |
| settings | key, value; schema version, retention, theme, permissions metadata |

Sensitive labels/metadata require encryption or minimization; visible indexes must be documented. Do not claim full-text encrypted search: search decrypted records only while unlocked, or use a deliberately reviewed keyed index. Referential integrity enforced in repository layer. Client deletion previews related records, cascades in transaction; exports and external copies cannot be recalled.

## 6. Implementation architecture
```text
Toolbar popup ── launch ── Full-page React workspace
       │                         │
       └── Side panel ───────────┤
                                 │ typed commands/events
                         Service worker (MV3)
                         │ permissions / alarms / tabs / notifications
                         │
           IndexedDB repository + encrypted local vault
                         │
        Module services: PDF / OCR / import / rules / templates
                         │
       Content scripts (approved origins; minimal page access)
                         │
         Optional Relay adapter → existing authorized Relay API
```
- WXT + TypeScript + React + Tailwind; Dexie, Zod, PDF.js, pdf-lib, Tesseract.js, SheetJS CE, JSZip, Web Crypto, Vitest, Playwright/Chromium extension tests. Verify current versions, licenses, MV3 compatibility and dependency security before implementation; bundle assets locally, no CDN/remote executable code.
- Service worker is event-driven, not persistent. Long OCR/PDF jobs run in a dedicated worker owned by the workspace/offscreen context only where supported and justified. Persist job progress; canceled/closed contexts can restart safely. No keepalive hacks.
- Minimal permissions: storage, sidePanel, alarms/notifications/tabGroups only when needed; activeTab/scripting for explicit active-tab work; request narrow optional host permissions for supported sites. Avoid global `<all_urls>` by default. Screenshot permission only on user action, subject to browser API constraints.
- Typed messages: `GET_CONTEXT`, `SELECT_CLIENT`, `SCAN_FORM`, `PREVIEW_FILL`, `APPLY_FILL`, `WATCH_SNAPSHOT`, `SAVE_SOP_STEP`, `INSERT_DRAFT`. Validate with schemas; check sender, tab, origin, client/case, command allowlist and nonce; never pass whole client database into a content script. Return `{ok,data}` or `{ok:false,error:{code,message,retryable}}`.
- Route structure: `/overview`, `/clients`, `/clients/:id`, `/cases/:id`, `/tasks`, `/relay`, `/documents`, `/sheetflow`, `/docmatch`, `/smartcopy`, `/processbook`, `/deskflow`, `/portalwatch`, `/replyflow`, `/settings`, `/backup`.

```text
arges-agency-suite/
  entrypoints/{background.ts,popup/,sidepanel/,app/,content.ts}
  src/{components/,layouts/,routes/,state/,schemas/,repositories/,security/,messaging/}
  src/modules/{relay,docready,sheetflow,docmatch,smartcopy,processbook,deskflow,portalwatch,replyflow}/
  src/workers/{ocr,pdf,import}/
  assets/{icons,ocr-languages}/
  tests/{unit,integration,e2e,fixtures}/
  docs/{permissions,privacy,backup,release}/
  wxt.config.ts
```

## 7. Security, privacy and backups
- Local-first does not automatically mean secure. Obtain agency/client authorization; minimize collection, set retention, provide deletion and export. Assess applicable privacy laws and agency obligations before deployment.
- Encrypt sensitive records/blobs with AES-GCM, unique random IV per encryption; derive key from passphrase using reviewed KDF parameters and random salt, version key metadata. Keep unlocked key in memory only; lock on idle/restart. Worker termination must not lead to plaintext key persistence; re-unlock as needed. No password recovery backdoor. OS/browser compromise remains a risk.
- Content scripts run only on approved sites and receive only fields explicitly selected for the operation. Treat external DOM, OCR and imported files as untrusted; sanitize text, no innerHTML of untrusted content, no eval, CSP compliant. No automatic secret capture, remote telemetry or third-party transfer by default.
- Backup page: encrypted versioned archive, manifest, checksum, restore preview, duplicate handling, passphrase confirmation. Test recovery; warn that uninstall/profile deletion may remove data. Multi-device synchronization is not provided; manual encrypted transfer may conflict and is not team collaboration.
- Storage: show usage/quota estimate, configurable document retention, warn before quota exhaustion, handle write failure. No promise of unlimited storage. Activity history is local and not tamper-proof enterprise auditing.

## 8. Development sequence and release gates
| Phase | Deliverable | Exit gate |
|---|---|---|
| 0 | Scaffold, design tokens, permissions, vault, demo fixtures | lock/unlock, migration and backup tests pass |
| 1 | Clients, cases, tasks, SheetFlow CSV/XLSX import, SmartCopy manual fields | import + copy + client switching tested |
| 2 | SheetFlow form mappings, DocMatch basic rules | safe preview/fill on 3 authorized test portals or fixtures; no submit |
| 3 | DocReady, local OCR, PDF export | corrupt/large files, low-confidence OCR and output validation tested |
| 4 | DeskFlow, ReplyFlow | restore and draft-only actions tested |
| 5 | ProcessBook, PortalWatch | consent/redaction, pause, stale status and throttling tested |
| 6 | Relay adapter or standalone mode | authorization, account isolation, disconnect tested |
| 7 | Pilot, accessibility, privacy documentation, release | agency acceptance, restore test, permission audit, no critical defects |

Pilot with synthetic records first, then authorized real records at one agency. Collect feedback manually; measure median form entry time, errors caught, task completion, OCR review rate and failures. Do not collect sensitive telemetry. Expand portal support only after explicit testing. Every module must have empty/offline/error states and documented limitations. No estimate of engineering time or guaranteed compatibility is assumed.

## 9. Cost and commercial boundary
| Item | Free edition |
|---|---|
| Hosting / cloud DB / paid AI / paid OCR | $0 recurring if entirely local |
| Local processing / storage | Uses agency device resources |
| Existing Relay server | Separate, variable; optional |
| Chrome Web Store | Potential one-time developer registration fee; verify before publishing |
| Distribution | Unpacked for development; store or managed deployment for production as appropriate |
| Engineering, support, security reviews, backups | Real labor/device costs; not $0 total ownership |

Potential later paid tier: encrypted team sync, role-based access, centralized backups, reporting, approved API integrations and managed monitoring. Keep the free core usable offline; do not silently transmit local data when introducing cloud features.

## 10. Definition of done
A new agency employee can install the extension, create an encrypted vault, import a spreadsheet, choose one client, extract/review data from a document, prepare a checklist-compliant export, fill a supported test form with preview, detect a mismatch, save portal links, record a sanitized SOP, monitor an authorized open page, draft a message and optionally link an authorized email. They can export/restore their vault and remove all local records. Every step works without a paid API; email/portal functions require internet and authorized access. All nine modules share the same client/case IDs, design and navigation. The blueprint is a specification, not an implemented or tested extension.
