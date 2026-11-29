# relaybot.

**One calm inbox for all your student Gmail accounts.**

relaybot. is a Chrome extension for education agents who keep many students' Gmail
accounts signed into one Chrome profile. Instead of logging into each account and
hunting for updates, relaybot. quietly checks every signed-in account on a gentle
schedule and brings the mail that matters — offer letters, visa decisions, CAS/I-20/CoE,
refunds — into a single, searchable side-panel inbox, each mail labelled by student and
country.

No API keys. No passwords. No server. It reuses the Gmail sessions already in your
browser and stores everything locally on your machine.

_Made by [Arges](https://argesbd.com)._

---

## What it does

- **Unified inbox** across every Gmail account signed into Chrome — 5 or 300, it scales.
- **Smart importance detection**: a large built-in, country-aware keyword set
  (admissions, visa, finance, rejections) plus trusted sender domains. Each mail is
  tagged **High / Medium / Normal** with the reasons it was flagged.
- **Per-country tabs** — UK, Italy, Malta, Europe, USA, Canada, Australia, New Zealand,
  Malaysia, South Korea, Japan, Other — each row shown as **`Student Name (Country)`**.
- **Search** across student, country, subject, sender and message text — including mail
  that has since dropped out of Gmail's unread list.
- **Reader view**: click a mail to read it in the side panel (sender, time, why it was
  flagged, and the message text), with **Open in Gmail** to jump straight to that exact
  mail in the right account.
- **Handled checkbox** on every mail, plus **Hide handled**.
- **Side panel**: pin it beside whatever you're doing, or pop out to a full tab.
- **New accounts sync automatically** — a freshly signed-in student is discovered on the
  next scan with no setup.
- **Gentle on Google**: slow, randomised passes with a configurable interval. It only
  reads; it never logs in, sends, or clicks.
- **Private**: everything stays in your browser. Export to JSON/CSV or clear any time.

## How it works

Each account signed into Chrome has an index (`u/0`, `u/1`, …). Gmail exposes a
long-standing unofficial per-account feed of unread inbox mail at
`mail.google.com/mail/u/<N>/feed/atom`, readable using the login Chrome already holds.
relaybot. walks those feeds in the background, maps each account to its email address,
classifies every new mail against the keyword/country engine, and stores the results.
Opening a mail fetches its fuller text best-effort from Gmail's basic HTML view.

## Install (developer mode)

1. Open **`chrome://extensions`**.
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select the **`extension/`** folder.
4. Pin **relaybot.** to the toolbar. Click it to open the side panel.
5. Open **Settings** (gear icon) and paste your student list as `email, name, country`
   — one per line (copy-paste from a spreadsheet works). Click **Save students**.
6. Hit the **scan** icon for a first pass, or let the schedule run.

## Good to know (limits)

- The atom feed is **unofficial** — it has worked for years, but Google could change it.
  If it ever stops, the fallback is reading the Gmail page directly.
- It sees **unread inbox mail only** (up to ~20 per account per pass). A mail you read in
  Gmail before a scan reaches it can be missed — so relaybot. keeps its own history and
  lets you search it.
- **Chrome must be open** for scans to run, and sessions can expire; accounts that need a
  re-login are flagged.
- Alerts are **not instant** by design — a full cycle across 200+ accounts takes roughly
  30–60 minutes, kept deliberately slow so the traffic looks natural.

## Project layout

```
extension/
  manifest.json          MV3 manifest (side panel, alarms, notifications)
  assets/                app icons, logo, bundled fonts (Inter, Source Serif 4, OFL)
  src/
    engine.js            country list + keyword rules + classifier (shared, pure)
    storage.js           chrome.storage wrapper + defaults
    background.js        service worker: scheduled scan, feed parse, badge, notifications
    panel.html/.css/.js  the unified inbox + reader (side panel)
    options.html/.css/.js settings, roster import, keyword editor, export
    theme.css            shared design tokens (warm neutral, light + dark)
```

## Roadmap ideas

- "Needs re-login" strip for expired accounts.
- Daily digest and optional phone push (e.g. via Telegram).
- Snooze / follow-up reminders per student.
