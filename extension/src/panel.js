// relaybot. — side panel controller
import { COUNTRY_LABEL, COUNTRY_TAG, COUNTRIES } from "./engine.js";

const $ = s => document.querySelector(s);
const el = (t, c) => { const e = document.createElement(t); if (c) e.className = c; return e; };

const state = {
  items: {}, roster: {}, accounts: {}, settings: {}, meta: {},
  scope: "important", country: "all", search: "", hideHandled: false,
  openId: null,
};

const isFull = new URLSearchParams(location.search).get("full") === "1";
if (isFull) document.body.classList.add("full");

// ---------- boot ------------------------------------------------------------
init();
async function init() {
  await load();
  wire();
  render();
  chrome.storage.onChanged.addListener(changes => {
    let touched = false;
    for (const k of ["items", "roster", "accounts", "settings", "meta"]) {
      if (changes[k]) { state[k] = changes[k].newValue || {}; touched = true; }
    }
    if (touched) render();
  });
}

async function load() {
  const got = await chrome.storage.local.get(["items", "roster", "accounts", "settings", "meta"]);
  state.items = got.items || {};
  state.roster = got.roster || {};
  state.accounts = got.accounts || {};
  state.settings = got.settings || {};
  state.meta = got.meta || {};
}

// ---------- wiring ----------------------------------------------------------
function wire() {
  $("#btnScan").addEventListener("click", async () => {
    const b = $("#btnScan"); b.classList.add("spin");
    try { await chrome.runtime.sendMessage({ type: "scanNow" }); } catch (_) {}
    setTimeout(() => b.classList.remove("spin"), 1200);
  });
  $("#btnFull").addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("src/panel.html?full=1") });
  });
  $("#btnSettings").addEventListener("click", () => chrome.runtime.openOptionsPage());

  const search = $("#search");
  search.addEventListener("input", () => {
    state.search = search.value.trim().toLowerCase();
    $("#searchClear").hidden = !state.search;
    renderList();
  });
  $("#searchClear").addEventListener("click", () => {
    search.value = ""; state.search = ""; $("#searchClear").hidden = true; search.focus(); renderList();
  });

  $("#segScope").addEventListener("click", e => {
    const b = e.target.closest(".seg-btn"); if (!b) return;
    state.scope = b.dataset.scope;
    [...$("#segScope").children].forEach(c => c.classList.toggle("active", c === b));
    renderTabs(); renderList();
  });

  $("#hideHandled").addEventListener("change", e => { state.hideHandled = e.target.checked; renderTabs(); renderList(); });

  $("#readerBack").addEventListener("click", closeReader);
  $("#readerHandle").addEventListener("click", () => { if (state.openId) toggleHandled(state.openId); });
  $("#openGmail").addEventListener("click", openInGmail);
  $("#toggleRead").addEventListener("click", () => { if (state.openId) toggleRead(state.openId); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && state.openId) closeReader(); });
}

// ---------- filtering -------------------------------------------------------
function matchesScope(m) {
  if (state.hideHandled && m.handled) return false;
  if (state.scope === "important") return m.flagged;
  if (state.scope === "finance") return m.finance;
  if (state.scope === "unread") return !m.read;
  return true; // all
}
function matchesSearch(m) {
  if (!state.search) return true;
  const hay = [
    m.student, COUNTRY_LABEL[m.country], COUNTRY_TAG[m.country],
    m.subject, m.from, m.fromEmail, m.snippet, m.body, m.accountEmail,
    (m.reasons || []).join(" "),
  ].join("  ").toLowerCase();
  return state.search.split(/\s+/).every(t => hay.includes(t));
}
function visibleItems() {
  return Object.values(state.items)
    .filter(matchesScope)
    .filter(m => state.country === "all" || m.country === state.country)
    .filter(matchesSearch)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

// ---------- render ----------------------------------------------------------
function render() { renderTabs(); renderList(); renderFooter(); }

function renderTabs() {
  const tabs = $("#tabs");
  // Count per country at current scope (ignoring the country filter itself).
  const pool = Object.values(state.items).filter(matchesScope).filter(matchesSearch);
  const counts = {};
  for (const m of pool) counts[m.country] = (counts[m.country] || 0) + 1;

  const present = COUNTRIES.filter(c => counts[c.key]);
  const frag = document.createDocumentFragment();

  const allBtn = el("button", "tab" + (state.country === "all" ? " active" : ""));
  allBtn.innerHTML = `All <span class="count">${pool.length}</span>`;
  allBtn.onclick = () => { state.country = "all"; renderTabs(); renderList(); };
  frag.appendChild(allBtn);

  for (const c of present) {
    const b = el("button", "tab" + (state.country === c.key ? " active" : ""));
    b.innerHTML = `${c.tag} <span class="count">${counts[c.key]}</span>`;
    b.onclick = () => { state.country = c.key; renderTabs(); renderList(); };
    frag.appendChild(b);
  }
  // If the selected country vanished (e.g. scope change), fall back to All.
  if (state.country !== "all" && !counts[state.country]) state.country = "all";
  tabs.replaceChildren(frag);
}

function renderList() {
  const list = $("#list");
  const status = $("#status");
  const items = visibleItems();

  if (!items.length) { list.replaceChildren(); status.replaceChildren(emptyState()); return; }
  status.replaceChildren();

  const frag = document.createDocumentFragment();
  for (const m of items) frag.appendChild(rowFor(m));
  list.replaceChildren(frag);
}

function rowFor(m) {
  const row = el("div", `row ${m.priority}${m.read ? " read" : ""}${m.handled ? " handled" : ""}`);
  row.dataset.id = m.id;

  const rail = el("div", "rail");

  const main = el("div", "r-main");
  const top = el("div", "r-top");
  const name = el("span", "r-name");
  const who = m.student || prettyAccount(m.accountEmail) || m.from || "Unknown";
  name.innerHTML = `${escapeHtml(who)} <span class="ctry">(${COUNTRY_TAG[m.country] || "Other"})</span>`;
  top.appendChild(name);
  if (!m.read) top.appendChild(el("span", "r-unread"));
  main.appendChild(top);

  const subj = el("div", "r-subject"); subj.textContent = m.subject; main.appendChild(subj);
  const snip = el("div", "r-snippet"); snip.textContent = m.snippet || m.from; main.appendChild(snip);

  if (m.reasons && m.reasons.length) {
    const rs = el("div", "r-reasons");
    for (const r of m.reasons.slice(0, 3)) { const c = el("span", "chip reason"); c.textContent = r; rs.appendChild(c); }
    main.appendChild(rs);
  }

  const side = el("div", "r-side");
  const time = el("span", "r-time"); time.textContent = relTime(m.ts); side.appendChild(time);
  const check = el("button", "r-check" + (m.handled ? " on" : ""));
  check.title = m.handled ? "Handled — click to undo" : "Mark handled";
  check.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`;
  check.addEventListener("click", e => { e.stopPropagation(); toggleHandled(m.id); });
  side.appendChild(check);

  row.append(rail, main, side);
  row.addEventListener("click", () => openReader(m.id));
  return row;
}

function emptyState() {
  const e = el("div", "empty");
  const img = el("img"); img.src = "../assets/logo-256.png"; img.alt = "";
  const h = el("h3"); const p = el("p");
  const anyItems = Object.keys(state.items).length > 0;
  if (!anyItems) {
    h.textContent = "No mail scanned yet";
    p.innerHTML = `relaybot<span class="dot" style="color:var(--accent)">.</span> checks your signed-in Gmail accounts on a gentle schedule. Hit scan to run the first pass, or add your student list in Settings.`;
  } else if (state.search) {
    h.textContent = "Nothing matches";
    p.textContent = `No mail for “${state.search}”. Try a student name, a country, or a keyword.`;
  } else {
    h.textContent = "All clear here";
    p.textContent = "No mail under this filter. Switch to All, or change the country tab.";
  }
  e.append(img, h, p);
  return e;
}

function renderFooter() {
  const meta = $("#ftMeta");
  const n = Object.values(state.accounts).filter(a => a.status === "ok").length;
  const last = state.meta?.lastScan ? relTime(state.meta.lastScan) : "never";
  meta.textContent = `${n} account${n === 1 ? "" : "s"} · scanned ${last}`;
}

// ---------- reader ----------------------------------------------------------
async function openReader(id) {
  const m = state.items[id];
  if (!m) return;
  state.openId = id;
  if (!m.read) { await patchItem(id, { read: true }); }

  const r = $("#reader");
  r.hidden = false; r.setAttribute("aria-hidden", "false");
  requestAnimationFrame(() => r.classList.add("open"));

  $("#readerCrumb").innerHTML = `${escapeHtml(m.student || prettyAccount(m.accountEmail))} <span style="color:var(--accent-2)">(${COUNTRY_TAG[m.country] || "Other"})</span>`;
  $("#readerHandle").classList.toggle("on", !!m.handled);
  $("#toggleRead").textContent = "Mark unread";

  const body = $("#readerBody");
  const chips = `<div class="rb-chips">
      <span class="chip country">${COUNTRY_LABEL[m.country] || "Other"}</span>
      ${(m.reasons || []).map(x => `<span class="chip reason">${escapeHtml(x)}</span>`).join("")}
      ${m.finance ? '<span class="chip finance">Finance</span>' : ""}
    </div>`;
  const initials = (m.from || m.student || "?").trim().charAt(0).toUpperCase();
  body.innerHTML = `
    ${chips}
    <div class="rb-subject">${escapeHtml(m.subject)}</div>
    <div class="rb-from">
      <div class="rb-avatar">${escapeHtml(initials)}</div>
      <div class="rb-from-meta">
        <div class="rb-from-name">${escapeHtml(m.from || m.fromEmail)}</div>
        <div class="rb-from-addr">${escapeHtml(m.fromEmail)}</div>
      </div>
      <div class="rb-time">${fullTime(m.ts)}</div>
    </div>
    <div class="rb-content" id="rbContent"></div>`;

  const content = $("#rbContent");
  // Show snippet immediately, then try to enrich with the full body.
  content.textContent = m.snippet || "";
  if (m.body) {
    content.textContent = m.body;
  } else if (state.settings.fetchBodies !== false) {
    const loading = el("div", "rb-loading");
    loading.innerHTML = `<span class="rb-spinner"></span> Loading full message…`;
    body.appendChild(loading);
    try {
      const res = await chrome.runtime.sendMessage({ type: "getBody", accountIndex: m.accountIndex, msgHex: m.msgHex });
      loading.remove();
      if (res && res.ok && res.body) {
        content.textContent = res.body;
        await patchItem(id, { body: res.body });
      } else {
        addReaderNote(body, "Couldn’t load the full message here. Open it in Gmail for the complete email.");
      }
    } catch (_) {
      loading.remove();
      addReaderNote(body, "Couldn’t load the full message here. Open it in Gmail for the complete email.");
    }
  }
}
function addReaderNote(body, text) {
  const note = el("div", "rb-note"); note.textContent = text; body.appendChild(note);
}
function closeReader() {
  const r = $("#reader");
  r.classList.remove("open");
  state.openId = null;
  setTimeout(() => { r.hidden = true; r.setAttribute("aria-hidden", "true"); }, 280);
}

function openInGmail() {
  const m = state.items[state.openId]; if (!m) return;
  const url = m.msgHex
    ? `https://mail.google.com/mail/u/${m.accountIndex}/#inbox/${m.msgHex}`
    : `https://mail.google.com/mail/u/${m.accountIndex}/#inbox`;
  chrome.tabs.create({ url });
}

// ---------- mutations -------------------------------------------------------
async function patchItem(id, patch) {
  const got = await chrome.storage.local.get("items");
  const items = got.items || {};
  if (!items[id]) return;
  items[id] = { ...items[id], ...patch };
  state.items = items;
  await chrome.storage.local.set({ items });
  refreshBadge(items);
}
async function toggleHandled(id) {
  const m = state.items[id]; if (!m) return;
  await patchItem(id, { handled: !m.handled });
  if (state.openId === id) $("#readerHandle").classList.toggle("on", !m.handled);
  renderTabs(); renderList();
}
async function toggleRead(id) {
  const m = state.items[id]; if (!m) return;
  const nowRead = !m.read;
  await patchItem(id, { read: nowRead });
  $("#toggleRead").textContent = nowRead ? "Mark unread" : "Mark read";
  if (!nowRead) closeReader();
  renderList();
}
function refreshBadge(items) {
  const n = Object.values(items).filter(m => m.flagged && !m.read && !m.handled).length;
  try { chrome.action.setBadgeText({ text: n ? String(n > 999 ? "999+" : n) : "" }); } catch (_) {}
}

// ---------- utils -----------------------------------------------------------
function prettyAccount(email) { return email ? email.split("@")[0] : ""; }
function escapeHtml(s) {
  return (s || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function relTime(ts) {
  if (!ts) return "";
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  const d = new Date(ts);
  if (s < 86400 * 7) return d.toLocaleDateString(undefined, { weekday: "short" });
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
function fullTime(ts) {
  if (!ts) return "";
  return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
