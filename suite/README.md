# ARGES Agency Suite

One Chrome extension (Manifest V3) with nine tools for education, immigration and
recruitment agencies, sharing one encrypted local database and one client list.
Local-first: no hosted database, paid AI or OCR service is needed. The full
product specification is in [docs/SPECIFICATION.md](docs/SPECIFICATION.md).

> Status: **0.9.0 release candidate (Phase 7)**. All nine tools are usable:
> clients, cases, tasks, Relay, SheetFlow, SmartCopy, DocMatch, DocReady with
> local passport OCR, DeskFlow, ReplyFlow, ProcessBook and PortalWatch. The
> remaining step is a pilot at one agency ([docs/pilot.md](docs/pilot.md)).
> Install: [docs/release/README.md](docs/release/README.md). Privacy:
> [docs/privacy/README.md](docs/privacy/README.md). Limits:
> [docs/limitations.md](docs/limitations.md).

## What Phase 7 adds

* **Accessibility pass**: every workspace page, dialog, the popup and every
  side panel tab are checked with axe-core against WCAG 2.1 A and AA, in light
  and dark themes (`tests/e2e/a11y.mjs`). Secondary text was darkened to meet
  AA contrast, links inside text are underlined, and the skip link now works
  with the workspace's hash routing. Keyboard: skip link first, visible focus,
  every control on the overview reachable with Tab.
* **Permission audit**: `tests/unit/permission-audit.test.ts` fails if the
  committed release build asks for anything not documented in
  `docs/permissions`, gets install-time host access, declares content scripts,
  exposes files to web pages, or loads code from the network.
* **Restore test**: a vault using every tool is backed up, restored into a new
  vault with a different passphrase, and every tool reads its data back
  (`tests/integration/restore-all.test.ts`). This found and fixed a bug: saved
  emails lost their mailbox directory after such a restore. The Relay sign-in
  is now left out of backups.
* **Documentation**: privacy page and draft store disclosure, known
  limitations, pilot and acceptance plan, release checklist and notes. CI
  uploads a release ZIP of `ready-to-load/`.
* **Not done by this release**: the agency pilot and acceptance. Those need
  people at an agency; the plan is in [docs/pilot.md](docs/pilot.md).

## What Phase 6 adds

* **Relay (/relay)**: agency email next to the client list, in three ways.
  1. **Save from Gmail** (free, no server): open an email in Gmail, open the
     ARGES side panel and click **Save email**. ARGES reads the open
     conversation in that tab only, shows the mailbox and messages, and saves
     the ones you tick. By default only sender, subject, date and a link are
     kept; tick **Keep the message text** to keep the text too (encrypted).
     No password, cookie or session token is ever read.
  2. **Add email by hand**: mailbox, sender, subject, date, optional Gmail link
     and text, for mail that is not in Gmail.
  3. **Connect Relay** (optional): if the agency runs the Relay server in this
     repository (`server/`), enter its address and password once. The password
     goes to that server only and is not saved; ARGES keeps the sign-in it gets
     back, encrypted, asks Chrome for access to that one server, and pulls
     message details page by page from where it left off. Full text is loaded
     only when you press **Show full text**, and kept only if you choose to.
     **Disconnect** forgets the sign-in, gives back the server access and
     removes Relay emails not linked to a client. If the server refuses the
     sign-in (for example its password changed), counts are hidden and ARGES
     asks you to sign in again.
* **Client matching is a suggestion**: an email is matched to a client only by
  explicit evidence (the client's email as sender, recipient or mailbox, or the
  client ID or a case reference written in the subject or text). One clear
  match shows as "Suggested"; more than one shows "2 possible" and you must
  choose. Nothing is linked until you click **Link to client** (or confirm
  **Review and link all**, which lists every single-match email first and
  never includes ambiguous ones).
* **One copy per message**: an email is identified by its mailbox and Gmail
  message id, so saving it again (from Gmail or through Relay) updates it and
  never duplicates it. **Open in Gmail** names the mailbox in the link
  (`authuser=`), so an email from mailbox A opens mailbox A (or asks you to
  sign in to it), never whichever account is first in Chrome.
* Linked emails show on the client's **Communications** tab, with **Create
  task** and **Draft reply** (opens ReplyFlow with the client and case
  selected). Unlinked emails are removed after a period you choose (7, 30, 90
  or 365 days). The overview shows the Relay unread count only while Relay is
  connected and synced, never a false zero.

## What Phase 5 adds

* **PortalWatch (side panel → Watch, and /portalwatch)**: open a client's
  portal page, press **Pick the status area** and click the status text. ARGES
  previews the text it will compare (times and dates ignored by default) and
  saves a rule for that client and case. While that page is open in a tab and
  ARGES is unlocked, it reads the area at the chosen interval (15 minutes by
  default, never more than once a minute per site, less often after failures).
  A real change creates one alert (toolbar badge, and a Chrome notification if
  you allowed it) with before/after text and a suggested case status, which is
  applied only if you click it. "Login required", "Area not found", "Page not
  open", "Stale" and "Paused" are shown as such and never counted as a change.
  ARGES never opens, reloads, logs in to or submits a page, and nothing is
  checked while Chrome is closed: it is not a 24/7 service.
* **ProcessBook (side panel → Record, and /processbook)**: record a guide on
  one tab. Pages you open, buttons and links you click and which fields you
  fill in become steps ("Fill in “Email”"); typed values are never recorded and
  password, one-time-code, card and hidden fields are skipped entirely. Pause
  stops recording. **Add screenshot** (after a one-time warning) opens a
  redaction editor with form fields already blacked out; drag to black out
  more. Only the redacted copy is kept, and Cancel keeps nothing. In
  ProcessBook, edit, reorder and annotate steps, add redacted images,
  duplicate, make a new version, preview, and export a ZIP (JSON for import,
  Markdown, a self-contained HTML page you can print to PDF, and images) or
  Markdown alone. Imports are validated and links re-cleaned.

## What Phase 4 adds

* **DeskFlow (/deskflow)**: a workspace per client (and optionally per case)
  holds an ordered list of links, each with a category (portal, institution,
  mail, reference, other), plus notes and a status note. Add links by address,
  or **Save open tabs** to pick from the tabs you have open (Chrome asks once
  for permission to read tab addresses). Before a link is saved, sign-in
  tokens, session ids, signatures and `user:password@` are removed and you are
  told what was removed; keeping the full address is a per-link choice after
  review. Only http and https links are accepted.
* **Restore** opens the ticked links (all by default) in one Chrome tab group
  named `<client ID> · <workspace>`. Restoring again reuses tabs still open and
  only reopens the ones you closed. ARGES never closes, moves or reloads other
  tabs, and restore brings back pages, not logins or form contents. Eight or
  more links ask for confirmation first. **Archive** hides a workspace and
  leaves the client untouched.
* **ReplyFlow (/replyflow)**: six built-in templates (documents still needed,
  payment reminder, application submitted, interview notice, offer received,
  general follow-up) that you can edit, plus your own. Variables such as
  `{{client.givenName}}`, `{{case.institution}}`, `{{case.deadline}}` and
  `{{case.missingDocuments}}` come from an allowlist, and
  `{{#if case.deadline}}…{{/if}}` shows a part only when there is a value.
  Nothing else is allowed: unknown names are rejected when you save. Every save
  is a new version; the last ten can be restored.
* **Side panel → Reply**: choose a template and case, edit the draft, then
  **Copy** or **Insert draft**. A value that is missing (for example no
  deadline) stays as a visible `{{…}}` marker and blocks copy and insert until
  you type it or delete it. Insert draft puts the text into an open Gmail or
  WhatsApp Web compose box as plain text, above any signature, and fills an
  empty Gmail subject. It never sends. On any other site, ARGES says so and
  Copy still works. Switching client discards the draft. Message texts are not
  stored; only the action (copy/insert, template id) goes into the activity log.

## What Phase 3 adds

* **DocReady (/documents, or a client's Documents tab → Open in DocReady)**:
  drop PDFs and images for the current client. Each file is checked on its own
  (type by content, not extension; 25 MB and 300-page limits; encrypted, corrupt
  and empty files rejected with a reason) and stored encrypted. Duplicates are
  spotted by SHA-256. A category is suggested from the file name and can be
  changed. Tools: merge to PDF / images to PDF, rotate, extract or reorder
  pages, resize, compress (warns first; signed PDFs are flagged because any
  change breaks the signature). **Originals are never changed**: every tool
  saves a new document that records what it was made from.
* **Checklists**: a checklist per institution lists required categories, the
  naming pattern (e.g. `{family}_{given}_{category}`), allowed formats and size
  and page limits. DocReady shows what is missing or too large, and proposes
  export names (duplicates get `_2`, `_3`). **Export ZIP** writes the selected
  client's files with those names plus a `manifest.txt` (checklist status and
  SHA-256 of each file).
* **Passport OCR (SmartCopy → Read a passport, or DocReady → Read passport)**:
  reads the machine-readable zone and printed fields on this computer with a
  bundled Tesseract engine. Values whose MRZ check digit agrees are marked
  *verified*; anything flagged, repaired or unchecked is marked *review* and is
  never ticked for you. You edit, tick and save the values you accept; the
  original reading is kept beside your edit. Reading can be cancelled.
* **DocMatch documents column**: checks now compare the profile with the values
  read from documents. A value still awaiting review can never count as a match.

The OCR engine (MRZ parser, deskew and image clean-up, printed-field reader)
comes from the agency's earlier IVAC Autofiller Pro v4.8 extension, with its
logging removed and its assets bundled. Language data: `eng` from
tessdata_fast (Apache-2.0) and `mrz` from DoubangoTelecom (BSD-3); provenance
and hashes are in `assets/ocr-languages/README.md`. Limits: printed-field
reading is tuned for Bangladeshi passport layouts (the MRZ works for any ICAO
passport), and there is no manual crop yet.

## What Phase 2 adds

* **Form fill (side panel → Fill)**: open a form, choose the client, press
  **Scan this page**. ARGES lists the visible inputs, selects and textareas it
  can fill, matched by autocomplete hints, field names and labels, and shows the
  value it would write. Dates are written only in a format the page states
  (placeholder such as DD/MM/YYYY, or a date input) or that you choose; select
  options must match exactly; names are never split; fields that already hold a
  value are not replaced unless ticked. Password, hidden, file, one-time-code,
  CAPTCHA and payment fields and embedded frames are never touched. **Fill**
  writes only the ticked fields with normal input/change events, then checks
  each value stuck. ARGES never submits. A reload or navigation invalidates the
  preview.
* **Teach fields / site templates**: map any field to a client field (and pick
  a date format), then **Save mapping for this site**. The template (origin +
  path pattern, selector, label, field, format, version) is reused for every
  client. If the page later changes (field gone or label changed) ARGES warns
  and stops auto-filling those fields until you save again. Templates and
  allowed sites are listed under SheetFlow → Form templates.
* **Site access**: ARGES reaches a page only after you click its toolbar button
  (or Alt+Shift+A) on it and open the sidebar, or after you choose **Always
  allow ARGES on this site**. See [docs/permissions](docs/permissions/README.md).
* **DocMatch basic rules (side panel → Check, and /docmatch)**: compares the
  profile with the values on the open form (whitespace/case normalized text,
  exact passport number, dates read in the page's format), a configurable
  passport validity window (default 6 months) and the agency's required fields.
  Statuses: match, mismatch, missing, uncertain, not checked. A missing source is
  "not checked", never a pass. **Resolve manually** records a reason and time;
  it carries forward only while the compared values stay the same. **Export
  report** writes a CSV for one client with the rule version and form page.

## What Phase 1 adds

* **Clients**: search (over decrypted records, while unlocked), status/program/
  country filters, sortable columns, add, edit, archive, delete with a preview of
  linked records, CSV export with a plain-text warning. Client detail tabs:
  Overview, Cases, Documents, Data, Communications, Tasks, Activity.
* **Cases**: institution, portal address, reference, status, deadline, checklist,
  notes and case tasks. **Tasks**: add, complete, due today/overdue views.
* **Current client**: one selection shared by the workspace header, popup and
  side panel. Switching clears the case and any revealed values.
* **SheetFlow import** (CSV and .xlsx): sheet and header row choice, column
  mapping to canonical fields or typed custom fields, leading zeros and Unicode
  kept, original values stored beside normalized ones, explicit date-order choice
  (never guessed), formulas without saved values flagged, duplicate detection by
  ID / passport / email with merge, skip or new, and an all-or-nothing commit.
  The .xlsx reader is a small read-only parser on JSZip, because the maintained
  SheetJS build is only distributed from its own CDN.
* **SmartCopy**: grouped copy cards (Personal, Passport, Contact, Education,
  Custom), date format choice, pinned fields, search, masked passport number
  until revealed, bulk copy of ticked fields; also in the side panel.

## Phase 0 foundation

* WXT + TypeScript + React + Tailwind v4 scaffold; design tokens from spec §2.4
  (light default, dark optional), responsive workspace shell (§2.1), toolbar
  popup launcher (§2.3) and side panel frame (§2.2).
* Encrypted vault: create, lock, unlock, idle auto-lock, change passphrase,
  throttled wrong attempts. See [docs/privacy/encryption.md](docs/privacy/encryption.md).
* IndexedDB (Dexie) schema for every store in spec §5, with versioned, tested
  migrations, and repositories that seal sensitive fields and cascade deletes.
* Encrypted, versioned backup with checksum, restore preview, duplicate handling
  and all-or-nothing restore; delete-all-local-data. See [docs/backup](docs/backup/README.md).
* Synthetic demo data (clearly labelled, removable in one step).
* Typed, schema-validated messaging with a fixed command allowlist.
* Minimal permissions: `storage`, `sidePanel`, `alarms`. See [docs/permissions](docs/permissions/README.md).

## Install (no build needed)

1. Download the repository (green **Code** button → **Download ZIP**) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the folder **`suite/ready-to-load`**
   (the one that contains `manifest.json`, not `suite/` itself).
4. Pin ARGES from the puzzle-piece menu, click it, then **Open workspace** and
   create your vault.

To update later, download the new ZIP, replace the folder, and click the reload
icon on the ARGES card in `chrome://extensions`. Your data stays in Chrome, but
keep an encrypted backup before updating.

## Develop

```bash
cd suite
npm install
npm run dev        # opens Chromium with the extension loaded and live reload
npm run build      # production build in .output/chrome-mv3
npm run package    # build and refresh suite/ready-to-load (commit it with your change)
```

Load the build by hand: `chrome://extensions` → Developer mode → **Load unpacked**
→ choose `suite/.output/chrome-mv3`. Click the ARGES toolbar icon, then
**Open workspace**, and create a vault.

## Test

```bash
npm run compile    # TypeScript
npm test           # unit + integration (Vitest, fake IndexedDB)
npm run test:e2e   # builds, then drives the real extension in Chromium (Playwright)
```

The e2e run needs a Playwright Chromium (`npx playwright install chromium`) or
`CHROMIUM_PATH` pointing at a Chromium binary. Screenshots are written to
`tests/e2e/screenshots/`.

Phase 0 exit gate (spec §8): **lock/unlock** (`tests/unit/vault.test.ts`),
**migration** (`tests/integration/migrations.test.ts`) and **backup**
(`tests/integration/backup.test.ts`) tests, plus the e2e flow.

Phase 1 exit gate: **import** (`tests/unit/sheetflow-*.test.ts`,
`tests/integration/import-commit.test.ts`), **copy** and **client switching**
(`tests/unit/smartcopy.test.ts`), plus the e2e import → select → copy → switch flow.

Phase 2 exit gate: safe preview/fill on three fixture portals with no submit
(`tests/fixtures/portals/`: a labelled university form, a framework-style visa
form with controlled inputs, a recruitment form with name-only fields and a
changed version for drift). Unit: `tests/unit/fill.test.ts`,
`tests/unit/docmatch.test.ts`; integration: `tests/integration/fill-checks.test.ts`;
real Chromium: `tests/e2e/fill.mjs` (scan, fill, no submit, page reload blocks
fill, teach and reuse for another client, drift, Check with manual resolution).

Phase 7 gate: **restore test** (`tests/integration/restore-all.test.ts`),
**permission audit** (`tests/unit/permission-audit.test.ts`), **accessibility**
(`tests/e2e/a11y.mjs`), no known vulnerabilities (`npm audit`). Agency
acceptance is the pilot in [docs/pilot.md](docs/pilot.md).

Phase 6 exit gate: **authorization** (`tests/integration/relay.test.ts`:
wrong password stores nothing, the token is sealed and the password never
stored, a refused token flips to "sign in again" with no counts),
**account isolation** (same message id in two mailboxes stays two items,
each opening its own mailbox; mailbox addresses sealed; matching never picks
between two clients, `tests/unit/relay.test.ts`) and **disconnect** (token
forgotten, unlinked Relay mail removed, linked mail kept, no further calls).
Also: cursor paging without duplicates, reimport without duplicates, text only
on request, retention. Real Chromium: `tests/e2e/flow6.mjs` against a local
server with Relay's API (`tests/fixtures/fake-relay.mjs`).

Phase 5 exit gate: **consent/redaction** (`tests/unit/processbook.test.ts`:
no values and no password/OTP/card fields in steps, escaped exports;
`tests/integration/processbook.test.ts`: sealed guides and images, PNG/JPEG
only, export → import round trip), **pause, stale status and throttling**
(`tests/unit/portalwatch.test.ts`, `tests/integration/portalwatch.test.ts`:
one alert per change, timestamps ignored, login/missing area never a change,
paused rules never read, per-site gap, backoff, stale). Real Chromium:
`tests/e2e/flow5.mjs` (pick area, change → one alert → proposed status, login
and redesign pages, pause; record with pause, screenshot cancel, redacted
pixels verified in the exported image, import round trip).

Phase 4 exit gate: **restore** (`tests/unit/deskflow.test.ts`: correct
group, unrelated tabs untouched, closed or dragged-out tabs reopened without
duplicates, link cleaning; `tests/integration/deskflow-replyflow.test.ts`:
sealed links without tokens, archive keeps the client, cascade delete) and
**draft-only** (`tests/unit/replyflow.test.ts`: strict parser, missing
deadline flagged, injected `{{…}}` and markup never evaluated). Real Chromium:
`tests/e2e/flow4.mjs` (save tabs without session tokens, restore into the
client's group beside an unrelated group, reopen a closed tab, archive; missing
deadline blocks copy; insert into Gmail- and WhatsApp-like compose boxes with
no send; client switch discards the draft; unsupported page falls back to
copy).

Phase 3 exit gate: **corrupt/large files** (`tests/unit/docready.test.ts`:
type sniffing, size/page limits, encrypted/corrupt/empty PDFs, PDF operations
and naming), **low-confidence OCR** (`tests/unit/ocr-mrz.test.ts`: check-digit
failures and repairs are never marked verified; review values never pre-ticked)
and **output validation** (`tests/integration/documents.test.ts`: export holds
only the selected client's files with a correct manifest, derived documents keep
originals, cascade delete, OCR → profile → DocMatch). Real Chromium:
`tests/e2e/docs.mjs` (offline OCR of a synthetic passport with cancel, corrupt
file rejection, merge, ZIP export, DocMatch document match).

## Layout

```
entrypoints/   background.ts, app/ (workspace), popup/, sidepanel/,
               fill.content.ts (form scanner, injected on demand only)
src/           components, layouts, routes, state, schemas, repositories,
               security (crypto, vault), backup, messaging, fixtures, modules
tests/         unit, integration, e2e
docs/          specification, permissions, privacy, backup, release,
               relay-api, limitations, pilot
```

## Relationship to relaybot.

The `extension/` and `server/` folders at the repository root are relaybot., the
existing email inbox. It is unchanged. The suite's Relay module connects to its
server as an optional integration, using the API described in
[docs/relay-api.md](docs/relay-api.md). Its hosting costs are separate from
the suite and not covered by the zero-cost promise.
