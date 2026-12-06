# Permissions

ARGES asks for the fewest Chrome permissions each phase needs. Permissions are
added in the phase that uses them, and host access is always *optional*: the
user grants it per site, at the moment it is needed.

## Current (Phase 7, release candidate)

| Permission | Why |
|---|---|
| `storage` | `chrome.storage.session` holds the unlocked vault key in memory (never on disk) so every ARGES page shares one unlock. `chrome.storage.local` holds non-sensitive preferences such as the theme. |
| `sidePanel` | The side panel UI (§2.2). |
| `alarms` | A once-a-minute check that locks the vault after the idle timeout. |
| `activeTab` | Chrome gives ARGES temporary access to the tab the user is on only after they click the ARGES toolbar button or press its shortcut (Alt+Shift+A) there. Access ends when the tab navigates away. |
| `scripting` | Injects the form scanner into that one tab when the user presses **Scan** in the side panel. Nothing is injected into any page otherwise; there is no declared content script. |
| `tabGroups` | DeskFlow reopens a client's saved links as one named tab group. It only creates and names groups; it never closes, moves or reloads other tabs. No install warning. |
| optional `tabs` | Never granted at install. Asked for only when the user chooses DeskFlow → **Save open tabs**, so ARGES can list the addresses and titles of open tabs for the user to pick from. Chrome shows it as "Read your browsing history". Without it, links can still be added by address and restored. Remove it at any time in Chrome's extension details. |
| optional `notifications` | Never granted at install. Asked for when the user saves a PortalWatch rule with "Show a Chrome notification" ticked. The notification names the rule only, never the new status text. Without it, changes still show on the toolbar badge and in PortalWatch. |
| optional host permissions `https://*/*`, `http://*/*` | Never granted at install. The side panel offers **Always allow ARGES on this site**, which asks Chrome for that one origin (e.g. `https://apply.example.edu/*`). Allowed sites are listed, and can be removed, under SheetFlow → Form templates. Relay → **Connect Relay** asks for the Relay server's one origin the same way, and **Disconnect** gives it back. |

Phase 3 (DocReady and OCR) adds **no permissions**. It changes one thing in the
manifest: the extension pages' Content Security Policy is
`script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. `wasm-unsafe-eval`
lets Chrome compile the bundled Tesseract WebAssembly; it does not allow `eval`
of JavaScript or any remote script. The OCR worker, engine and language data
(`ocr/` in the build) and the PDF.js worker are all files inside the extension.
Nothing is fetched from a CDN, and documents never leave the device. Exports
are ordinary browser downloads, so `downloads` is not requested.

Phase 4 (ReplyFlow) adds nothing new for message drafts: **Insert draft**
reaches the Gmail or WhatsApp Web tab the same way Fill does (activeTab after
the toolbar button, or a site the user allowed), runs one function that puts
the reviewed text into the open compose box, and returns. It never presses
Enter, clicks Send or reads the conversation.

Phase 5 uses only permissions already listed:

* **PortalWatch** needs the site permission for the portal (asked when a rule
  is saved). The background alarm that already runs once a minute then looks
  for a tab where that page is open and reads the text of the chosen area with
  one injected function. It never opens, reloads or logs in to a page, never
  reads form values, and stops while the vault is locked.
* **ProcessBook** injects its recorder only after the user presses **Record**
  in the side panel, and asks for the site permission so the recording can
  follow the user to the next page. Screenshots use
  `tabs.captureVisibleTab`, which Chrome allows only right after the user
  clicked the ARGES button on that tab (`activeTab`); otherwise ARGES asks the
  user to click it. Only the redacted copy is kept.

Phase 6 (Relay) adds no new permission:

* **Save email** reads the Gmail tab the same way Fill does (activeTab after
  the toolbar button, or the site permission for `https://mail.google.com`),
  with one injected function that returns the open conversation's mailbox
  address, subject and the expanded messages. It runs only when the user
  presses Save email, reads no cookies, passwords or session tokens, and
  changes nothing on the page.
* **Connect Relay** asks for the optional host permission of the Relay server
  the user typed (`https://relay.example.com/*`), only at the moment they
  press Connect. Requests to it carry the Relay sign-in token and nothing else
  from ARGES except the message ids being asked for. Plain `http://` is refused
  except for `127.0.0.1` and `localhost`.

Not requested: `<all_urls>` at install, `tabs` at install, `notifications`,
`downloads`, `nativeMessaging`. The workspace finds its own tab with
`runtime.getContexts` (Chrome 116+), so it does not need `tabs`.

What the scanner may do on a page: read the structure and labels of visible
inputs, selects and textareas; write values the user ticked in the preview,
with normal input/change events; read back values for a DocMatch check. It
never reads or writes password, hidden, file, one-time-code, CAPTCHA or payment
fields, never clicks buttons, never submits, and answers only messages from
ARGES carrying the nonce set when it was injected.

The e2e build (`npm run build:e2e`, used only by `tests/e2e/fill.mjs`) adds a
host permission for `http://127.0.0.1/*`, `<all_urls>` (screenshots without a
toolbar click) and the `tabs` permission so tests can run without a permission
prompt, and lowers PortalWatch's per-site gap from 60 s to 1 s. It is never committed to `ready-to-load/`.

Every change to this list must update this file and the e2e check that asserts
no host permissions are requested by default.
