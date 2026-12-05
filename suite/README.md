# ARGES Agency Suite

One Chrome extension (Manifest V3) with nine tools for education, immigration and
recruitment agencies, sharing one encrypted local database and one client list.
Local-first: no hosted database, paid AI or OCR service is needed. The full
product specification is in [docs/SPECIFICATION.md](docs/SPECIFICATION.md).

> Status: **Phase 0** (foundation). The workspace, popup and side panel exist;
> the nine tools show where they will live and which phase delivers them.

## What Phase 0 includes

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

## Layout

```
entrypoints/   background.ts, app/ (workspace), popup/, sidepanel/
src/           components, layouts, routes, state, schemas, repositories,
               security (crypto, vault), backup, messaging, fixtures, modules
tests/         unit, integration, e2e
docs/          specification, permissions, privacy, backup, release
```

## Relationship to relaybot.

The `extension/` and `server/` folders at the repository root are relaybot., the
existing email inbox. It is unchanged. The suite's Relay module (Phase 6) will
connect to it as an optional integration.
