// relaybot. — background service worker
// Two sources of mail:
//   1. The hub: a Google Sheet that every connected student account sends its mail to
//      (see apps-script/). This covers students in other Chrome profiles.
//   2. Gmail accounts signed into THIS Chrome profile, read from Gmail's atom feed.
import { classify, DEFAULT_RULES } from "./engine.js";
import { getAll, get, set } from "./storage.js";

const FEED_ALARM = "relaybot-feed";
const HUB_ALARM = "relaybot-hub";
const FEED = i => `https://mail.google.com/mail/u/${i}/feed/atom`;

// ---------- lifecycle -------------------------------------------------------
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.alarms.clear("relaybot-scan"); // alarm name used by v1.0
  await setup();
  runAll();
});
chrome.runtime.onStartup.addListener(setup);

async function setup() {
  try { await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); } catch (_) {}
  await ensureAlarms(true);
}

chrome.alarms.onAlarm.addListener(a => {
  if (a.name === FEED_ALARM) scanFeeds();
  else if (a.name === HUB_ALARM) syncHub();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case "scanNow": runAll(); sendResponse({ ok: true }); break;
      case "rescheduleAlarm": await ensureAlarms(true); sendResponse({ ok: true }); break;
      case "testHub": sendResponse(await testHub(msg.url, msg.token)); break;
      case "hubChanged": await set({ meta: { ...(await get("meta")), hubCursor: 1, hubError: "" } }); syncHub(); sendResponse({ ok: true }); break;
      case "reclassify": await reclassifyAll(); sendResponse({ ok: true }); break;
      case "patch": await patchItem(msg.id, msg.patch); sendResponse({ ok: true }); break;
      default: sendResponse({ ok: false });
    }
  })();
  return true;
});

async function ensureAlarms(force) {
  const { settings } = await getAll();
  const want = [
    [FEED_ALARM, settings.feedEnabled !== false ? Math.max(10, Number(settings.intervalMinutes) || 45) : 0],
    [HUB_ALARM, settings.hubUrl ? Math.max(2, Number(settings.hubMinutes) || 5) : 0],
  ];
  for (const [name, mins] of want) {
    const cur = await chrome.alarms.get(name);
    if (!mins) { if (cur) await chrome.alarms.clear(name); continue; }
    if (force || !cur || cur.periodInMinutes !== mins) {
      await chrome.alarms.clear(name);
      await chrome.alarms.create(name, { periodInMinutes: mins, delayInMinutes: 0.5 });
    }
  }
}

function runAll() { syncHub(); scanFeeds(); }

// ---------- shared helpers --------------------------------------------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jitter = (a, b) => a + Math.floor(Math.random() * Math.max(1, b - a));

// Serialise every read-modify-write of storage so the hub sync, the feed scan
// and the panel's own edits never overwrite each other.
let chain = Promise.resolve();
function exclusive(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

async function setMeta(patch) {
  return exclusive(async () => set({ meta: { ...(await get("meta")), ...patch } }));
}

// Add mail we haven't seen before. Never touches existing items, so the read and
// handled flags you set in the panel are always kept.
async function addItems(newItems) {
  if (!newItems.length) return 0;
  return exclusive(async () => {
    const items = await get("items");
    let added = 0;
    const fresh = [];
    for (const m of newItems) {
      if (items[m.id]) continue;
      items[m.id] = m;
      fresh.push(m);
      added++;
    }
    await set({ items });
    await updateBadge(items);
    const settings = await get("settings");
    const high = fresh.filter(m => m.priority === "high" && !m.read);
    if (settings.notify && high.length && fresh.length < 60) notify(high); // skip the big first import
    return added;
  });
}

function buildItem(base, { settings, roster }) {
  const rules = [...DEFAULT_RULES, ...(settings.customRules || [])];
  const row = roster[(base.accountEmail || "").toLowerCase()];
  const cls = classify(
    { subject: base.subject, snippet: base.snippet, body: base.body, fromEmail: base.fromEmail },
    { rules, trustedDomains: settings.trustedDomains, rosterCountry: row?.country }
  );
  // Spam is checked because university mail sometimes lands there, but junk
  // shouldn't be High or trigger notifications: cap it at Medium.
  const reasons = base.spam && cls.flagged ? ["In spam folder", ...cls.reasons] : cls.reasons;
  const priority = base.spam && cls.priority === "high" ? "medium" : cls.priority;
  return {
    ...base,
    student: row?.name || "",
    country: cls.country,
    priority,
    reasons,
    finance: cls.finance,
    flagged: cls.flagged,
    handled: false,
    firstSeen: Date.now(),
  };
}

// Read / handled flags from the panel go through the same lock.
async function patchItem(id, patch) {
  const allowed = {};
  for (const k of ["read", "handled"]) if (k in (patch || {})) allowed[k] = !!patch[k];
  return exclusive(async () => {
    const items = await get("items");
    if (!items[id]) return;
    items[id] = { ...items[id], ...allowed };
    await set({ items });
    await updateBadge(items);
  });
}

// Re-run the classifier over stored mail (after roster / keyword changes).
async function reclassifyAll() {
  return exclusive(async () => {
    const { items, settings, roster } = await getAll();
    for (const id of Object.keys(items)) {
      const m = items[id];
      const fresh = buildItem(m, { settings, roster });
      items[id] = { ...m, student: fresh.student, country: fresh.country, priority: fresh.priority,
        reasons: fresh.reasons, finance: fresh.finance, flagged: fresh.flagged };
    }
    await set({ items });
    await updateBadge(items);
  });
}

// ---------- source 1: the hub ----------------------------------------------
let hubRunning = false;
async function syncHub() {
  if (hubRunning) return;
  const state = await getAll();
  const { settings } = state;
  if (!settings.hubUrl || !settings.readToken) return;
  hubRunning = true;
  await setMeta({ hubSyncing: true });
  let cursor = Number(state.meta.hubCursor) || 1;
  let error = "";
  let accounts = null;
  try {
    for (let page = 0; page < 25; page++) {
      const url = `${settings.hubUrl}?token=${encodeURIComponent(settings.readToken)}&cursor=${cursor}&limit=250`;
      const res = await fetchJson(url);
      if (!res.ok) { error = res.error || "The hub didn’t answer"; break; }
      accounts = res.accounts || accounts;
      const fresh = await getAll(); // roster/settings may have changed mid-sync
      const items = (res.items || []).filter(r => r.id && r.account).map(r => buildItem(hubToBase(r), fresh));
      await addItems(items);
      cursor = res.cursor;
      await setMeta({ hubCursor: cursor });
      if (!res.more) break;
    }
  } catch (e) {
    error = String(e?.message || e);
  }
  const patch = { hubSyncing: false, hubError: error };
  if (!error) patch.lastHubSync = Date.now();
  await setMeta(patch);
  if (accounts) await set({ hubAccounts: accounts });
  hubRunning = false;
}

function hubToBase(r) {
  const account = String(r.account).toLowerCase();
  const { name, email } = splitAddress(r.from);
  return {
    id: `${account}:${r.id}`,
    source: "hub",
    accountEmail: account,
    accountIndex: null,
    msgHex: r.id,
    threadId: r.threadId,
    link: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account)}#all/${r.id}`,
    from: name || email,
    fromEmail: email,
    subject: r.subject || "(no subject)",
    snippet: r.snippet || "",
    body: r.body || "",
    ts: Number(r.date) || Date.now(),
    read: !r.unread,
    spam: !!r.spam,
  };
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 45000);
  try {
    const r = await fetch(url, { credentials: "omit", redirect: "follow", signal: ctrl.signal });
    const text = await r.text();
    try { return JSON.parse(text); }
    catch (_) { return { ok: false, error: explainGooglePage(r.status, r.url, text) }; }
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "The hub took too long to answer. Try again in a minute." : "Couldn’t reach the hub. Check your internet connection, then reload relaybot. in chrome://extensions." };
  } finally {
    clearTimeout(t);
  }
}

// Google answered with a web page instead of the hub's JSON. Work out which
// common setup slip caused it and say how to fix it.
const REDEPLOY = "In Apps Script click Deploy › Manage deployments › the pencil icon › Version: New version › Deploy. The URL stays the same.";
function explainGooglePage(status, finalUrl, html) {
  const text = pageText(html);
  const said = text ? ` Google said: “${text.slice(0, 160)}”` : "";
  if (/Script function not found:\s*doGet/i.test(text)) {
    return "The deployment doesn’t contain the hub code. Make sure you pasted the hub script (not the connector script) and pressed Save. Then: " + REDEPLOY;
  }
  if (/accounts\.google\.com/i.test(finalUrl || "") || /ServiceLogin|Sign in\s*[-–]\s*Google Accounts/i.test(html)) {
    return "Google wants a sign-in, so “Who has access” isn’t set to Anyone. In Apps Script: Deploy › Manage deployments › pencil icon › Who has access: Anyone (not “Anyone with Google account”) › Version: New version › Deploy.";
  }
  if (/authoriz|needs your permission|not been granted|permission to call/i.test(text)) {
    return "The hub hasn’t been given permission yet. In Apps Script, click Run (with checkHub selected) and allow access. Then: " + REDEPLOY + said;
  }
  if (status === 403 || /unable to open the file|you need access|request access|don.t have permission/i.test(text)) {
    return "Google refused access to the hub. In Apps Script: Deploy › Manage deployments › pencil icon. Check Execute as: Me and Who has access: Anyone (not “Anyone with Google account”). Choose Version: New version › Deploy." + said;
  }
  if (status === 404 || /Page Not Found|not found/i.test(text)) {
    return "That Web app URL doesn’t exist any more. Copy it again from Deploy › Manage deployments (it ends in /exec)." + said;
  }
  if (/Exception|Error:/i.test(text)) {
    return "The hub script hit an error. Run checkHub in Apps Script to see details, then " + REDEPLOY.charAt(0).toLowerCase() + REDEPLOY.slice(1) + said;
  }
  return `The hub sent a web page instead of data (HTTP ${status}).` + said + " Try opening the Web app URL in an Incognito window: it should show {\"ok\":false,\"error\":\"bad token\"}.";
}
function pageText(html) {
  const title = ((html.match(/<title[^>]*>([^<]*)/i) || [])[1] || "").trim();
  const body = html
    .replace(/<(script|style|noscript|title)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ").trim();
  return [title, body].filter(Boolean).join(" · ").slice(0, 400);
}

async function testHub(url, token) {
  url = (url || "").trim();
  if (/\/dev\/?$/.test(url)) {
    return { ok: false, error: "That’s the test URL (it ends in /dev). Use the Web app URL from Deploy › Manage deployments; it ends in /exec." };
  }
  if (/script\.google\.com\/(home|d\/|u\/\d+\/home)/.test(url)) {
    return { ok: false, error: "That’s the link to the code editor. Use the Web app URL from Deploy › Manage deployments; it ends in /exec." };
  }
  if (!/^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec\/?$/.test(url)) {
    return { ok: false, error: "That doesn’t look like a Web app URL. It starts with https://script.google.com/macros/s/ and ends with /exec." };
  }
  const res = await fetchJson(`${url}?token=${encodeURIComponent(token)}&cursor=999999999&limit=1`);
  if (!res.ok) {
    if (res.error === "bad token") return { ok: false, error: "The hub works, but its tokens don’t match this copy of relaybot. Click Copy hub script again, paste it over the old code, Save, then: " + REDEPLOY };
    return res;
  }
  return { ok: true, accounts: (res.accounts || []).length };
}

// ---------- source 2: accounts signed into this Chrome profile ----------------
let feedRunning = false;
async function scanFeeds() {
  if (feedRunning) return;
  const { settings, accounts: known } = await getAll();
  if (settings.feedEnabled === false) return;
  feedRunning = true;
  await setMeta({ scanning: true });

  const accounts = { ...known };
  const knownIdx = Object.keys(accounts).map(Number).filter(n => !Number.isNaN(n));
  const maxKnown = knownIdx.length ? Math.max(...knownIdx) : -1;
  const probeTo = Math.max(maxKnown, 0) + Math.max(3, Math.min(20, Number(settings.accountsToProbe) || 10));
  const emails = new Set();
  let miss = 0;

  try {
    for (let i = 0; i <= probeTo; i++) {
      const res = await readFeed(i);
      if (res.status === "ok") {
        // Gmail sends unknown /u/N slots back to the first account; stop at a repeat.
        if (res.email && emails.has(res.email)) break;
        if (res.email) emails.add(res.email);
        miss = 0;
        accounts[i] = { email: res.email, status: "ok", lastSeen: Date.now() };
        const state = await getAll();
        const items = res.entries.map(e => buildItem(feedToBase(e, i, res.email), state));
        await addItems(items);
      } else {
        if (accounts[i]) accounts[i] = { ...accounts[i], status: res.status, lastSeen: Date.now() };
        if (i > maxKnown && ++miss >= 2) break;
      }
      await sleep(jitter(settings.perAccountDelayMin, settings.perAccountDelayMax));
    }
    // Forget slots past the last real account.
    for (const k of Object.keys(accounts)) if (!accounts[k].email) delete accounts[k];
    await exclusive(() => set({ accounts }));
    await setMeta({ scanning: false, lastScan: Date.now(), lastError: "" });
  } catch (e) {
    await setMeta({ scanning: false, lastError: String(e?.message || e) });
  }
  feedRunning = false;
}

function feedToBase(e, i, email) {
  const account = (email || "").toLowerCase();
  return {
    id: account ? `${account}:${e.msgHex}` : `${i}:${e.msgHex}`,
    source: "feed",
    accountEmail: account,
    accountIndex: i,
    msgHex: e.msgHex,
    link: `https://mail.google.com/mail/u/${i}/#inbox/${e.msgHex}`,
    from: e.fromName || e.fromEmail || "",
    fromEmail: e.fromEmail || "",
    subject: e.subject || "(no subject)",
    snippet: e.snippet || "",
    body: "",
    ts: e.ts,
    read: false,
    spam: false,
  };
}

async function readFeed(i) {
  try {
    const r = await fetch(FEED(i), { credentials: "include", redirect: "follow" });
    if (r.status === 401 || r.status === 403) return { status: "loggedout" };
    if (!r.ok) return { status: "empty" };
    const text = await r.text();
    if (!/<feed[\s>]/i.test(text)) return { status: /accounts\.google|signin|ServiceLogin/i.test(text) ? "loggedout" : "empty" };
    return { status: "ok", ...parseFeed(text) };
  } catch (_) {
    return { status: "network" };
  }
}

// Minimal Atom parser (no DOMParser inside a service worker).
function parseFeed(xml) {
  const email = ((xml.match(/<title>[^<]*?for\s+([^<\s]+@[^<\s]+)/i) || [])[1] || "").toLowerCase();
  const entries = [];
  for (const chunk of xml.split(/<entry>/i).slice(1)) {
    const b = chunk.split(/<\/entry>/i)[0];
    const href = decodeXml((b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || "");
    let msgHex = (href.match(/[?&]message_id=([0-9a-f]+)/i) || [])[1] || "";
    if (!msgHex) {
      const dec = (pick(b, "id").match(/:(\d+)\s*$/) || [])[1];
      if (dec) msgHex = BigInt(dec).toString(16);
    }
    if (!msgHex) continue;
    const issued = pick(b, "issued") || pick(b, "modified");
    const ts = Date.parse(issued);
    entries.push({
      msgHex,
      subject: decodeXml(pick(b, "title")),
      snippet: decodeXml(pick(b, "summary")),
      fromName: decodeXml(pickIn(b, "author", "name")),
      fromEmail: decodeXml(pickIn(b, "author", "email")).toLowerCase(),
      ts: Number.isNaN(ts) ? Date.now() : ts,
    });
  }
  return { email, entries };
}
function pick(s, tag) {
  const m = s.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? m[1].trim() : "";
}
function pickIn(s, outer, inner) {
  const m = s.match(new RegExp(`<${outer}>([\\s\\S]*?)</${outer}>`, "i"));
  return m ? pick(m[1], inner) : "";
}
function decodeXml(s) {
  return (s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&amp;/g, "&").trim();
}

function splitAddress(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: "", email: s.toLowerCase() };
}

// ---------- badge + notifications ------------------------------------------
async function updateBadge(items) {
  const n = Object.values(items).filter(m => m.flagged && !m.read && !m.handled).length;
  try {
    await chrome.action.setBadgeText({ text: n ? String(n > 999 ? "999+" : n) : "" });
    await chrome.action.setBadgeBackgroundColor({ color: "#3d55c4" });
  } catch (_) {}
}

function notify(high) {
  const top = high[0];
  const who = top.student || top.accountEmail.split("@")[0];
  try {
    chrome.notifications.create(`relaybot-${Date.now()}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("assets/icon128.png"),
      title: high.length === 1 ? `${who}: ${top.reasons[0] || "Important mail"}` : `${high.length} important mails`,
      message: high.length === 1 ? top.subject : `${who}: ${top.subject}`,
      priority: 1,
    });
  } catch (_) {}
}

chrome.notifications.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("src/panel.html?full=1") });
});
