// relaybot. — inbox controller
import { COUNTRY_LABEL, COUNTRIES } from "./engine.js";

const $ = s => document.querySelector(s);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const state = {
  items: {}, accounts: {}, hubAccounts: [], roster: {}, settings: {}, meta: {},
  scope: "important", country: "all", search: "", hideHandled: false, openId: null,
};

const KEYS = ["items", "accounts", "hubAccounts", "roster", "settings", "meta"];

if (new URLSearchParams(location.search).get("full") === "1") document.body.classList.add("full");

init();

async function init() {
  const got = await chrome.storage.local.get(KEYS);
  for (const k of KEYS) state[k] = got[k] || (k === "hubAccounts" ? [] : {});
  wire();
  render();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let dirty = false;
    for (const k of KEYS) {
      if (changes[k]) { state[k] = changes[k].newValue || (k === "hubAccounts" ? [] : {}); dirty = true; }
    }
    if (dirty) render();
  });
  setInterval(renderFooter, 60_000);
}

// ---------- wiring ----------------------------------------------------------
function wire() {
  $("#btnScan").addEventListener("click", scanNow);
  $("#btnFull").addEventListener("click", () =>
    chrome.tabs.create({ url: chrome.runtime.getURL("src/panel.html?full=1") }));
  $("#btnSettings").addEventListener("click", () => chrome.runtime.openOptionsPage());

  const search = $("#search");
  search.addEventListener("input", () => {
    state.search = search.value.trim().toLowerCase();
    $("#searchClear").hidden = !state.search;
    renderTabs(); renderList();
  });
  $("#searchClear").addEventListener("click", () => {
    search.value = ""; state.search = ""; $("#searchClear").hidden = true;
    search.focus(); renderTabs(); renderList();
  });

  $("#segScope").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    state.scope = b.dataset.scope;
    for (const c of $("#segScope").children) c.classList.toggle("active", c === b);
    renderTabs(); renderList();
  });

  $("#hideHandled").addEventListener("click", e => {
    state.hideHandled = !state.hideHandled;
    e.currentTarget.setAttribute("aria-pressed", String(state.hideHandled));
    renderTabs(); renderList();
  });

  $("#readerBack").addEventListener("click", closeReader);
  $("#readerHandle").addEventListener("click", () => state.openId && toggleHandled(state.openId));
  $("#openGmail").addEventListener("click", openInGmail);
  $("#toggleRead").addEventListener("click", () => state.openId && toggleRead(state.openId));
  $("#copyLink").addEventListener("click", copyLink);

  document.addEventListener("keydown", e => {
    if (e.target.matches("input, textarea")) {
      if (e.key === "Escape") e.target.blur();
      return;
    }
    if (e.key === "Escape" && state.openId) closeReader();
    else if (e.key === "/" && !state.openId) { e.preventDefault(); search.focus(); }
  });
}

async function scanNow() {
  $("#btnScan").classList.add("spin");
  try { await chrome.runtime.sendMessage({ type: "scanNow" }); } catch (_) {}
  setTimeout(renderFooter, 1500);
}

// ---------- filtering -------------------------------------------------------
function inScope(m) {
  if (state.hideHandled && m.handled) return false;
  if (state.scope === "important") return m.flagged;
  if (state.scope === "finance") return m.finance;
  if (state.scope === "unread") return !m.read;
  return true;
}
function inSearch(m) {
  if (!state.search) return true;
  const hay = [displayName(m), COUNTRY_LABEL[countryOf(m)], m.subject, m.from, m.fromEmail,
    m.snippet, m.body, m.accountEmail, (m.reasons || []).join(" ")].join(" ").toLowerCase();
  return state.search.split(/\s+/).every(t => hay.includes(t));
}
const pool = () => Object.values(state.items).filter(inScope).filter(inSearch);
const visible = () => pool()
  .filter(m => state.country === "all" || countryOf(m) === state.country)
  .sort((a, b) => (b.ts || 0) - (a.ts || 0));

// ---------- render ----------------------------------------------------------
function render() { renderTabs(); renderList(); renderFooter(); }

function renderTabs() {
  const p = pool();
  const counts = {};
  for (const m of p) { const c = countryOf(m); counts[c] = (counts[c] || 0) + 1; }
  if (state.country !== "all" && !counts[state.country]) state.country = "all";

  const tab = (key, label, n) => {
    const b = h("button", state.country === key ? "active" : "");
    b.append(label, h("span", "n", String(n)));
    b.onclick = () => { state.country = key; renderTabs(); renderList(); };
    return b;
  };
  const nav = $("#tabs");
  nav.hidden = p.length === 0;
  nav.replaceChildren(
    tab("all", "All", p.length),
    ...COUNTRIES.filter(c => counts[c.key]).map(c => tab(c.key, countryName(c.key), counts[c.key]))
  );
}

function renderList() {
  const items = visible();
  if (!items.length) { $("#list").replaceChildren(emptyState()); return; }
  const frag = document.createDocumentFragment();
  for (const m of items) frag.appendChild(row(m));
  $("#list").replaceChildren(frag);
}

function row(m) {
  const r = h("div", "row" + (m.read ? "" : " unread") + (m.handled ? " handled" : ""));
  r.tabIndex = 0;

  const who = h("div", "r-who");
  who.append(h("b", null, displayName(m)), h("span", "c", `(${countryName(countryOf(m))})`));

  const side = h("div", "r-side");
  const check = h("button", "check" + (m.handled ? " on" : ""));
  check.title = m.handled ? "Handled. Click to undo" : "Mark handled";
  check.setAttribute("aria-label", check.title);
  check.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;
  check.addEventListener("click", e => { e.stopPropagation(); toggleHandled(m.id); });
  side.append(h("span", "r-time", relTime(m.ts)), check);

  r.append(who, side,
    h("div", "r-subject", m.subject || "(no subject)"),
    h("div", "r-snippet", m.snippet || m.from || ""));

  const label = priorityLabel(m);
  if (label || (m.reasons && m.reasons.length)) {
    const why = h("div", "r-why");
    if (label) why.append(h("span", `pri ${label.cls}`, label.text));
    if (m.reasons?.length) why.append(h("span", null, m.reasons.slice(0, 3).join(" · ")));
    r.append(why);
  }

  r.addEventListener("click", () => openReader(m.id));
  r.addEventListener("keydown", e => { if (e.key === "Enter") openReader(m.id); });
  return r;
}

function priorityLabel(m) {
  if (m.priority === "high") return { cls: "high", text: "High" };
  if (m.finance) return { cls: "finance", text: "Finance" };
  if (m.priority === "medium") return { cls: "medium", text: "Medium" };
  return null;
}

function emptyState() {
  const e = h("div", "empty");
  const has = Object.keys(state.items).length > 0;
  if (!has && !state.settings.hubUrl) {
    e.append(
      h("h3", null, "Connect your students"),
      h("p", null, "Set up the hub once, then connect each student’s Gmail in about a minute. Their mail lands here, even from other Chrome profiles."));
    const b = h("button", "btn solid", "Start setup");
    b.onclick = () => chrome.runtime.openOptionsPage();
    e.append(b);
  } else if (!has) {
    e.append(
      h("h3", null, "Nothing here yet"),
      h("p", null, "Connected students’ mail appears here within a few minutes. Connect more students from Settings."));
    const b = h("button", "btn solid", "Check now");
    b.onclick = scanNow;
    e.append(b);
  } else if (state.search) {
    e.append(h("h3", null, "No matches"),
      h("p", null, `Nothing for “${state.search}”. Try a student’s name, a country or a word from the subject.`));
  } else {
    e.append(h("h3", null, "You’re all caught up"),
      h("p", null, "No mail under this filter. Switch to All to see everything."));
  }
  return e;
}

function renderFooter() {
  const emails = new Set();
  for (const a of state.hubAccounts || []) if (a.account) emails.add(a.account.toLowerCase());
  for (const a of Object.values(state.accounts)) if (a.status === "ok" && a.email) emails.add(a.email);
  const n = emails.size;
  const lastTs = Math.max(state.meta?.lastHubSync || 0, state.meta?.lastScan || 0);
  const busy = state.meta?.hubSyncing || state.meta?.scanning;
  $("#btnScan").classList.toggle("spin", !!busy);
  const last = busy ? "checking…" : lastTs ? `checked ${relTime(lastTs, true)}` : "not checked yet";
  const err = state.meta?.hubError;
  $("#ftMeta").textContent = err ? "Hub problem · see Settings" : `${n} account${n === 1 ? "" : "s"} · ${last}`;
  $("#ftMeta").classList.toggle("warn", !!err);
}

// ---------- reader ----------------------------------------------------------
async function openReader(id) {
  const m = state.items[id]; if (!m) return;
  state.openId = id;
  if (!m.read) patchItem(id, { read: true });

  const reader = $("#reader");
  reader.hidden = false;
  requestAnimationFrame(() => reader.classList.add("open"));
  $("#readerHandle").classList.toggle("on", !!m.handled);
  $("#readerHandle").title = m.handled ? "Handled. Click to undo" : "Mark handled";
  $("#toggleRead").textContent = "Mark unread";

  const kicker = h("div", "rb-kicker");
  kicker.append(h("b", null, displayName(m)), ` · ${countryName(countryOf(m))}`);
  if (m.accountEmail) kicker.append(` · ${m.accountEmail}`);

  const from = h("div", "rb-from");
  const text = h("div", "rb-from-text");
  text.append(h("div", "rb-name", m.from || m.fromEmail), h("div", "rb-addr", m.fromEmail));
  from.append(h("div", "rb-avatar", initial(m.from || m.fromEmail)), text, h("div", "rb-date", fullTime(m.ts)));

  const parts = [kicker, h("h1", "rb-subject", m.subject || "(no subject)"), from];
  const label = priorityLabel(m);
  if (m.reasons?.length) {
    const why = h("div", "rb-why");
    why.append(h("span", "lbl", "Flagged"), h("span", null, [label?.text, ...m.reasons].filter(Boolean).join(" · ")));
    parts.push(why);
  }
  parts.push(h("div", "rb-content", m.body || m.snippet || ""));
  if (!m.body) {
    parts.push(h("div", "rb-note", m.source === "feed"
      ? "Gmail only shares a short preview for accounts in this Chrome profile. Open in Gmail to read the whole email, or connect this account through the hub to get full text."
      : "This email had no text content. Open in Gmail to see it."));
  }
  const body = $("#readerBody");
  body.replaceChildren(...parts);
  body.scrollTop = 0;
}

function closeReader() {
  const reader = $("#reader");
  reader.classList.remove("open");
  state.openId = null;
  setTimeout(() => { if (!state.openId) reader.hidden = true; }, 220);
}

function gmailLink(m) {
  if (m.link) return m.link;
  if (m.accountIndex != null) return `https://mail.google.com/mail/u/${m.accountIndex}/#inbox/${m.msgHex || ""}`;
  return `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(m.accountEmail)}#all/${m.msgHex || ""}`;
}
function openInGmail() {
  const m = state.items[state.openId]; if (!m) return;
  chrome.tabs.create({ url: gmailLink(m) });
}
async function copyLink() {
  const m = state.items[state.openId]; if (!m) return;
  const b = $("#copyLink");
  try {
    await navigator.clipboard.writeText(gmailLink(m));
    b.textContent = "Copied";
  } catch (_) {
    b.textContent = "Couldn’t copy";
  }
  setTimeout(() => { b.textContent = "Copy link"; }, 1600);
}

// ---------- mutations -------------------------------------------------------
async function patchItem(id, patch) {
  if (!state.items[id]) return;
  state.items = { ...state.items, [id]: { ...state.items[id], ...patch } }; // instant in the UI
  try { await chrome.runtime.sendMessage({ type: "patch", id, patch }); } catch (_) {}
}
async function toggleHandled(id) {
  const m = state.items[id]; if (!m) return;
  const on = !m.handled;
  await patchItem(id, { handled: on });
  if (state.openId === id) {
    $("#readerHandle").classList.toggle("on", on);
    $("#readerHandle").title = on ? "Handled. Click to undo" : "Mark handled";
  }
  renderTabs(); renderList();
}
async function toggleRead(id) {
  const m = state.items[id]; if (!m) return;
  await patchItem(id, { read: !m.read });
  if (m.read) closeReader(); // was read → now unread: back to the list
  else $("#toggleRead").textContent = "Mark unread";
  renderList();
}

// ---------- utils -----------------------------------------------------------
function rosterRow(m) { return m.accountEmail ? state.roster[m.accountEmail.toLowerCase()] : null; }
function displayName(m) {
  return rosterRow(m)?.name || m.student || (m.accountEmail ? m.accountEmail.split("@")[0] : "") || m.from || "Unknown";
}
function countryOf(m) {
  const c = rosterRow(m)?.country;
  return c && c !== "other" ? c : m.country || "other";
}
function countryName(k) {
  const short = { uk: "UK", usa: "USA", europe: "Europe", newzealand: "New Zealand", southkorea: "South Korea" };
  return short[k] || COUNTRY_LABEL[k] || "Other";
}
function initial(s) { return (s || "?").trim().replace(/^["']/, "").charAt(0).toUpperCase(); }
function relTime(ts, long) {
  if (!ts) return "";
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return long ? "just now" : "now";
  if (s < 3600) { const v = Math.floor(s / 60); return long ? `${v} min ago` : `${v}m`; }
  if (s < 86400) { const v = Math.floor(s / 3600); return long ? `${v} h ago` : `${v}h`; }
  const d = new Date(ts);
  if (s < 86400 * 6) return d.toLocaleDateString(undefined, { weekday: "short" });
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
function fullTime(ts) {
  return ts ? new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}
