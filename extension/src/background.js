// relaybot. — background service worker (the scanner)
import { classify, DEFAULT_RULES, normaliseCountry } from "./engine.js";
import { getAll, get, set, DEFAULTS } from "./storage.js";

const ALARM = "relaybot-scan";
const FEED = i => `https://mail.google.com/mail/u/${i}/feed/atom`;

// ---------- lifecycle -------------------------------------------------------
chrome.runtime.onInstalled.addListener(async () => {
  // Clicking the toolbar icon opens the side panel.
  try { await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); } catch (_) {}
  await ensureAlarm();
  scan("install");
});

chrome.runtime.onStartup.addListener(async () => {
  try { await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); } catch (_) {}
  await ensureAlarm();
});

chrome.alarms.onAlarm.addListener(a => { if (a.name === ALARM) scan("alarm"); });

// Messages from the panel / options page.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg?.type === "scanNow") { await scan("manual"); sendResponse({ ok: true }); }
    else if (msg?.type === "getBody") { sendResponse(await fetchBody(msg.accountIndex, msg.msgHex)); }
    else if (msg?.type === "rescheduleAlarm") { await ensureAlarm(true); sendResponse({ ok: true }); }
    else sendResponse({ ok: false });
  })();
  return true; // async
});

async function ensureAlarm(force = false) {
  const { settings } = await getAll();
  const mins = Math.max(10, Number(settings.intervalMinutes) || 45);
  const existing = await chrome.alarms.get(ALARM);
  if (force || !existing || Math.abs((existing.periodInMinutes || 0) - mins) > 0.01) {
    await chrome.alarms.clear(ALARM);
    await chrome.alarms.create(ALARM, { periodInMinutes: mins, delayInMinutes: 1 });
  }
}

// ---------- the scan --------------------------------------------------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jitter = (a, b) => a + Math.floor(Math.random() * Math.max(1, b - a));

async function scan(trigger) {
  const state = await getAll();
  if (state.meta.scanning) return;
  await set({ meta: { ...state.meta, scanning: true, lastError: "" } });

  const settings = state.settings;
  const rules = [...DEFAULT_RULES, ...(settings.customRules || [])];
  const roster = state.roster || {};
  const accounts = { ...state.accounts };
  const items = { ...state.items };

  // Which account indexes to visit: all known ones + a probe window past the max
  // known index, so freshly-added logins get discovered automatically.
  const known = Object.keys(accounts).map(Number).filter(n => !Number.isNaN(n));
  const maxKnown = known.length ? Math.max(...known) : -1;
  const probeTo = Math.max(maxKnown, 0) + Math.max(5, Number(settings.accountsToProbe) || 40);
  const indexes = [];
  for (let i = 0; i <= probeTo; i++) indexes.push(i);

  let missStreak = 0;         // consecutive empty/invalid indexes past known accounts
  let newHigh = 0;
  const highlights = [];
  let hadNetwork = false;

  try {
    for (const i of indexes) {
      const res = await readFeed(i);
      if (res.status === "network") { hadNetwork = true; }

      if (res.status === "ok") {
        missStreak = 0;
        accounts[i] = { email: res.email || accounts[i]?.email || "", status: "ok", lastSeen: Date.now() };
        const rosterRow = res.email ? roster[res.email.toLowerCase()] : null;

        for (const e of res.entries) {
          const id = `${i}:${e.msgId}`;
          if (items[id]) { // already have it — keep user flags, refresh nothing noisy
            continue;
          }
          const cls = classify(
            { subject: e.subject, snippet: e.snippet, fromEmail: e.fromEmail },
            { rules, trustedDomains: settings.trustedDomains, rosterCountry: rosterRow?.country }
          );
          if (!settings.showAllMail && !cls.flagged) continue;

          const student = rosterRow?.name || "";
          items[id] = {
            id,
            accountIndex: i,
            accountEmail: res.email || "",
            student,
            country: cls.country,
            from: e.fromName || e.fromEmail || "",
            fromEmail: e.fromEmail || "",
            subject: e.subject || "(no subject)",
            snippet: e.snippet || "",
            body: "",
            msgHex: e.msgHex,
            link: e.link || "",
            ts: e.ts || Date.now(),
            firstSeen: Date.now(),
            priority: cls.priority,
            reasons: cls.reasons,
            finance: cls.finance,
            flagged: cls.flagged,
            read: false,
            handled: false,
          };
          if (cls.priority === "high") {
            newHigh++;
            highlights.push({ student: student || res.email, subject: e.subject, country: cls.country });
          }
        }
      } else if (res.status === "loggedout") {
        if (accounts[i]) accounts[i] = { ...accounts[i], status: "loggedout", lastSeen: Date.now() };
        if (i > maxKnown) missStreak++;
      } else { // empty slot
        if (i > maxKnown) missStreak++;
      }

      // Stop probing once we've gone several empty slots past the known accounts.
      if (i > maxKnown && missStreak >= 4) break;

      await sleep(jitter(settings.perAccountDelayMin, settings.perAccountDelayMax));
    }

    await set({
      accounts,
      items,
      meta: { lastScan: Date.now(), scanning: false, lastError: hadNetwork ? "" : "" },
    });

    await updateBadge(items);
    if (settings.notify && newHigh > 0) notify(newHigh, highlights);
  } catch (err) {
    await set({ meta: { ...(await get("meta")), scanning: false, lastError: String(err && err.message || err) } });
  }
}

// Read + parse one account's atom feed.
async function readFeed(i) {
  let text;
  try {
    const r = await fetch(FEED(i), { credentials: "include", redirect: "follow" });
    if (!r.ok) {
      // 401/302-to-login etc. mean this slot isn't a signed-in account.
      return { status: r.status === 401 ? "loggedout" : "empty" };
    }
    const ct = (r.headers.get("content-type") || "");
    text = await r.text();
    if (!/xml|atom/i.test(ct) && !/<feed/i.test(text)) {
      // Got an HTML login/consent page instead of the feed.
      return { status: /sign ?in|login|accounts\.google/i.test(text) ? "loggedout" : "empty" };
    }
  } catch (e) {
    return { status: "network" };
  }
  return { status: "ok", ...parseFeed(text) };
}

// Minimal, dependency-free Atom parser (no DOMParser in a service worker).
function parseFeed(xml) {
  const email = (xml.match(/<title>\s*Gmail\s*-\s*[^<]*?for\s+([^<\s]+)/i) || [])[1] || "";
  const entries = [];
  const blocks = xml.split(/<entry>/i).slice(1);
  for (const b of blocks) {
    const block = b.split(/<\/entry>/i)[0];
    const subject = decodeXml(pick(block, "title"));
    const snippet = decodeXml(pick(block, "summary"));
    const idRaw = pick(block, "id"); // tag:gmail.google.com,2008:<decimal>
    const dec = (idRaw.match(/:(\d+)\s*$/) || [])[1] || "";
    const msgId = dec || idRaw;
    const msgHex = dec ? BigInt(dec).toString(16) : "";
    const linkHref = (block.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || "";
    const fromName = decodeXml(pickNested(block, "author", "name"));
    const fromEmail = decodeXml(pickNested(block, "author", "email"));
    const issued = pick(block, "modified") || pick(block, "issued");
    const ts = issued ? Date.parse(issued) : Date.now();
    entries.push({
      subject, snippet, msgId, msgHex,
      link: decodeXml(linkHref),
      fromName, fromEmail,
      ts: Number.isNaN(ts) ? Date.now() : ts,
    });
  }
  return { email, entries };
}

function pick(s, tag) {
  const m = s.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? m[1].trim() : "";
}
function pickNested(s, outer, inner) {
  const m = s.match(new RegExp(`<${outer}>([\\s\\S]*?)</${outer}>`, "i"));
  return m ? pick(m[1], inner) : "";
}
function decodeXml(s) {
  return (s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&").trim();
}

// ---------- best-effort full body ------------------------------------------
// Fetches Gmail's basic-HTML view of a single message and extracts readable text.
async function fetchBody(accountIndex, msgHex) {
  if (!msgHex) return { ok: false, body: "" };
  const url = `https://mail.google.com/mail/u/${accountIndex}/h/${Math.random().toString(36).slice(2)}/?v=pt&th=${msgHex}`;
  try {
    const r = await fetch(url, { credentials: "include", redirect: "follow" });
    const html = await r.text();
    if (/sign ?in|accounts\.google/i.test(html) && html.length < 4000) return { ok: false, body: "" };
    const body = extractReadable(html);
    return { ok: !!body, body };
  } catch (e) {
    return { ok: false, body: "" };
  }
}

function extractReadable(html) {
  // Gmail basic view wraps the message in a table; strip tags conservatively.
  let s = html;
  // drop scripts/styles/heads
  s = s.replace(/<script[\s\S]*?<\/script>/gi, "")
       .replace(/<style[\s\S]*?<\/style>/gi, "")
       .replace(/<head[\s\S]*?<\/head>/gi, "");
  // Try to isolate the message cell if present
  const mm = s.match(/<div class="?msg"?[^>]*>([\s\S]*?)<\/div>/i);
  if (mm) s = mm[1];
  s = s.replace(/<(br|\/p|\/div|\/tr|\/li)[^>]*>/gi, "\n")
       .replace(/<[^>]+>/g, " ")
       .replace(/&nbsp;/g, " ")
       .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
       .replace(/&#39;/g, "'").replace(/&amp;/g, "&")
       .replace(/[ \t]+/g, " ")
       .replace(/\n{3,}/g, "\n\n")
       .trim();
  // Trim obvious Gmail chrome lines.
  const lines = s.split("\n").filter(l => {
    const t = l.trim();
    if (!t) return true;
    return !/^(Gmail|Search|Compose|Inbox|Sign out|Older|Newer|Reply|Forward|Archive|Report spam|Delete|«|»)\b/i.test(t);
  });
  return lines.join("\n").slice(0, 8000).trim();
}

// ---------- badge + notifications ------------------------------------------
async function updateBadge(items) {
  const n = Object.values(items).filter(m => m.flagged && !m.read && !m.handled).length;
  try {
    await chrome.action.setBadgeText({ text: n ? String(n > 999 ? "999+" : n) : "" });
    await chrome.action.setBadgeBackgroundColor({ color: "#5b7cff" });
  } catch (_) {}
}

function notify(count, highlights) {
  const top = highlights[0];
  const title = count === 1 ? "New important mail" : `${count} new important mails`;
  let message = "";
  if (top) message = `${top.student} — ${top.subject}`.slice(0, 120);
  try {
    chrome.notifications.create(`relaybot-${Date.now()}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("assets/icon128.png"),
      title,
      message: message || "Open relaybot. to review.",
      priority: 1,
    });
  } catch (_) {}
}

chrome.notifications?.onClicked?.addListener(() => {
  try { chrome.tabs.create({ url: chrome.runtime.getURL("src/panel.html?full=1") }); } catch (_) {}
});
