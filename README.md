# relaybot.

**One calm inbox for all your student Gmail accounts.**

relaybot. is a Chrome extension for education agents who look after many students'
Gmail accounts, typically one Chrome profile per student. Instead of opening each
profile and hunting for updates, every student's mail flows into one searchable
side-panel inbox: offer letters, visa decisions, CAS/I-20/CoE, refunds, each labelled
by student and country, with the full email text.

No passwords, no API keys, no paid services. It runs on Google's own free Apps Script.

_Made by [Arges](https://argesbd.com)._

---

## What it does

- **One inbox for every student**, across 200–300+ accounts in separate Chrome profiles.
  It keeps working with those profiles closed.
- **Full email text** in a clean reader, plus **Open in Gmail** and **Copy link**.
- **Smart importance detection**: a country-aware keyword set (admissions, visa,
  finance, rejections) matched as whole words, plus trusted sender domains. Each mail
  is tagged High / Medium / Normal with the reasons.
- **Country tabs** (UK, Italy, Malta, Europe, USA, Canada, Australia, New Zealand,
  Malaysia, South Korea, Japan, Other), each row shown as `Student Name (Country)`.
- **Search** across student, country, subject, sender and the full message.
- **Handled** tick on every mail, **Hide handled**, read/unread, desktop notifications
  for new high-priority mail.
- **Spam folder checked** so misfiled university mail isn't missed.
- **Accounts list** showing every connected student and when they last synced.
- Side panel or full tab, light and dark.

## How it works

Chrome keeps every profile sealed off, so an extension in your profile can't read
students who live in their own Chrome profiles. relaybot. gets around that with
Google's own, free **Apps Script**:

```
 student Gmail ──(connector script, every 15 min, on Google's servers)──┐
 student Gmail ──────────────────────────────────────────────────────────┤
 … 300 students ─────────────────────────────────────────────────────────┤
                                                                         ▼
                                               relaybot. hub (a Google Sheet you own)
                                                                         │
                                         relaybot. extension pulls every 5 min
                                                                         ▼
                                                      one inbox in your side panel
```

- **Connector** (`extension/apps-script/connector.gs`): lives in a copy of a small
  Google Sheet inside each student's account. Every 15 minutes it sends that student's
  new mail (inbox, all tabs, and spam) with the full text to the hub. Read-only.
- **Hub** (`extension/apps-script/hub.gs`): a private Google Sheet in your account,
  published as a web app. It stores the mail and hands it to the extension. Two random
  tokens keep it private: one lets connectors write, the other lets only your
  extension read.
- **Extension**: pulls from the hub, classifies each mail and shows it.

Works with Chrome closed and PCs off. No passwords, no API keys, no paid services.
Accounts signed into your own Chrome profile can also be read directly (preview only).

## Setup

1. **Install the extension.** Open `chrome://extensions`, turn on **Developer mode**,
   click **Load unpacked** and choose the `extension/` folder. Pin relaybot.
2. **Open Settings** (the sliders icon) and follow **Connect students**:
   - **Step 1, once:** click **Copy hub script** and **Open Apps Script** (opens
     `script.new`), paste the script over the sample code and Save. Click **Run**
     (it runs `checkHub`) and allow access. Then **Deploy ›
     New deployment ›** gear icon **› Web app**, *Execute as: Me*, *Who has access:
     Anyone* (exactly "Anyone", not "Anyone with Google account"), Deploy, and paste the
     Web app URL (ends in `/exec`) into relaybot. If you change the code later, publish
     it with **Deploy › Manage deployments › pencil › Version: New version**. The hub
     creates a "relaybot. hub data" spreadsheet in your Drive by itself.
   - **Step 2, once:** create a Google Sheet called "relaybot. connector". In the
     **spreadsheet's own menu bar** (File, Edit, … **Extensions**, Help — not Chrome's
     puzzle-piece button) choose **Extensions › Apps Script**, paste the connector
     script and Save. Share the sheet as *Anyone with the link · Viewer* and paste its
     link into relaybot. Can't see the menu bar? Press Ctrl+Shift+F.
   - **Step 3, per student (about a minute):** in the student's Chrome profile open
     the copy link, click **Make a copy**, then **relaybot. › Connect this Gmail** and
     allow access. Google shows "Google hasn't verified this app" because it's your
     own script: click **Advanced › Go to relaybot. connector**.
3. **Add your student list** under Students as `email, name, country` (paste from a
   spreadsheet), so the inbox shows `Rahul Sharma (Italy)`.

The **Accounts** list in Settings shows every connected student, when they last
synced, and flags any that have gone quiet.

## Good to know

- On first connect, each student sends the last 30 days of mail. After that, new mail
  arrives within about 15–20 minutes.
- **Open in Gmail** opens the mail for that student's account. If that account isn't
  signed into the profile you're using, use **Copy link** and paste it into the
  student's profile. You rarely need to, because the full email shows in relaybot.
- Spam-folder mail is checked too and labelled "In spam folder", capped at Medium.
- Google's free limits are comfortably above what this needs (the connector runs a
  few seconds every 15 minutes).

## Project layout

```
extension/
  manifest.json          MV3 manifest (side panel, alarms, notifications)
  apps-script/
    hub.gs               the hub web app (stores mail, serves the extension)
    connector.gs         per-student connector (sends new mail to the hub)
  assets/                app icons, logo, bundled fonts (Inter, Source Serif 4, OFL)
  src/
    engine.js            country list + keyword rules + classifier (shared, pure)
    storage.js           chrome.storage wrapper + defaults
    background.js        service worker: hub sync, this-profile feed scan, badge, notifications
    panel.html/.css/.js  the unified inbox + reader (side panel)
    options.html/.css/.js settings, roster import, keyword editor, export
    theme.css            shared design tokens (warm neutral, light + dark)
```

## Roadmap ideas

- "Needs re-login" strip for expired accounts.
- Daily digest and optional phone push (e.g. via Telegram).
- Snooze / follow-up reminders per student.
