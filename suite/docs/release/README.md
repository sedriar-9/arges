# Release

## Current: 0.9.0 (release candidate)

All nine tools and spec phases 0–7 are built and tested. The remaining gate is
the agency pilot ([../pilot.md](../pilot.md)); after it passes, set the version
to 1.0.0 and record the result below.

### Install (no tools needed)

1. Download the repository ZIP from GitHub and unzip it.
2. Chrome → `chrome://extensions` → turn on **Developer mode** →
   **Load unpacked** → choose the `suite/ready-to-load` folder.
3. Pin ARGES, open it, create a vault.

`ready-to-load/` is the release build, refreshed with every change
(`npm run package`); CI fails if it is out of date. Each CI run also uploads
`arges-agency-suite-<version>.zip` (the same files) as a build artifact for the
Chrome Web Store or managed deployment.

### Upgrading

Load the new `ready-to-load` folder over the old one (or press reload on
chrome://extensions after replacing the folder). Data stays in the Chrome
profile and is migrated automatically. Export a backup first. A build older
than the data refuses to open it rather than damaging it.

## Release checklist

Before every release (and every phase PR):

1. `npm run compile` and `npm test` pass (unit, integration, permission audit,
   full restore test).
2. `npm run test:e2e` passes: every phase flow plus the accessibility audit
   (`tests/e2e/a11y.mjs`: axe-core WCAG 2.1 A/AA on every page and side panel
   tab, light and dark, and keyboard checks).
3. `tests/unit/permission-audit.test.ts` passes: the release manifest asks for
   exactly what [../permissions/README.md](../permissions/README.md) documents,
   with no install-time host access and no remote code.
4. [../privacy/visible-indexes.md](../privacy/visible-indexes.md) matches the
   schema, and [../privacy/README.md](../privacy/README.md) still describes
   what leaves the computer.
5. `npm audit` shows no known vulnerabilities.
6. `npm run package` and commit `ready-to-load/`.
7. Bump `version` in `package.json` (Chrome reads it from there).

Before publishing to the Chrome Web Store: check the developer registration
fee and current policies, fill the privacy questions from
[../privacy/README.md](../privacy/README.md), and use the release ZIP.

## Release notes

### 0.9.0 — release candidate

* Phase 7: accessibility pass (contrast of secondary text raised to WCAG AA in
  light mode, underlined in-text links, a working skip link), automated
  accessibility and permission audits, full restore test, privacy page,
  limitations, pilot plan.
* Fixed: a backup restored into a different vault lost the saved emails'
  mailbox directory (it was sealed with the old vault's key). Sealed settings
  are now re-encrypted on restore, the mailbox directory is merged, and the
  Relay sign-in is left out of backups (sign in again after restoring).
* Phase 6: Relay (save email from Gmail, add by hand, optional Relay server).
* Phases 0–5: vault and backup, clients, SheetFlow, SmartCopy, DocMatch,
  DocReady with local OCR, DeskFlow, ReplyFlow, ProcessBook, PortalWatch.

### Pilot result

Not yet run. See [../pilot.md](../pilot.md).
