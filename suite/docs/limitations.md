# Known limitations

What ARGES does not do, or does only partly. The spec requires every module to
document its limits (§8); this is the full list for the release candidate.

## Whole suite

* **One computer, one Chrome profile.** There is no team sync. Moving data
  means exporting a backup and restoring it; restoring into a vault that was
  also edited can produce conflicts (shown before restoring).
* **No password recovery.** A forgotten vault passphrase means the data cannot
  be read. Keep backups and their passphrase safe.
* **Desktop Chrome 116 or newer**, English only. Other Chromium browsers may
  work but are not tested.
* **Not tamper-proof.** The activity log is local and can be cleared with the
  rest of the data; it is not an audit trail.
* **Local encryption** does not protect against malware on the computer or
  someone using an unlocked session.

## Per tool

| Tool | Limits |
|---|---|
| Relay | Save email reads Gmail's page, which is not a public API; if Gmail changes, add the email by hand. Only expanded messages in the open conversation are offered. Relay sync stops after 25 pages (10,000 emails) per refresh and continues on the next. Relay sign-ins cannot be revoked one at a time (change `ADMIN_PASSWORD` to cut off all). Matching uses email addresses, client IDs and case references only, never names. |
| SheetFlow | Never submits. Fills standard inputs, selects and text areas; custom widgets, iframes, file uploads, passwords, one-time codes, CAPTCHAs and payment fields are left alone. Date formats and name splitting need confirmation. Formulas without cached values are flagged, macros never run. |
| DocMatch | Compares values; it is not an eligibility, authenticity, fraud or legal check. The expiry threshold is a setting, not visa law. |
| SmartCopy | OCR can be wrong. Printed-field reading is tuned for Bangladesh passports; other passports rely mostly on the machine-readable zone. Low-confidence values always need review. The OS clipboard cannot be reliably cleared. |
| DocReady | Originals are never changed. Size targets are best effort; compression rasterises and lowers quality. Encrypted or damaged PDFs are rejected. |
| ProcessBook | Records clicks and page changes, never typed values. After a page change Chrome may need one more click on the ARGES button before another screenshot. Guides do not replay themselves. |
| DeskFlow | Restores links, not logins or form contents. Listing open tabs needs the optional `tabs` permission. |
| PortalWatch | Works only while Chrome is open, ARGES is unlocked and the page is open in a tab. Checks run at most once a minute per site; Chrome alarms are not exact. It never reloads or logs in. |
| ReplyFlow | Inserts drafts into Gmail and WhatsApp Web compose boxes only; never sends. Other sites get Copy. |
