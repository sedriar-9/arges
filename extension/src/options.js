// relaybot. — settings controller
import { normaliseCountry, COUNTRY_LABEL } from "./engine.js";
import { DEFAULTS } from "./storage.js";

const $ = s => document.querySelector(s);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

let settings = {};
let roster = {};
let hubAccounts = [];
let profileAccounts = {};

boot();

async function boot() {
  const got = await chrome.storage.local.get(["settings", "roster", "hubAccounts", "accounts", "meta"]);
  settings = { ...DEFAULTS.settings, ...(got.settings || {}) };
  roster = got.roster || {};
  hubAccounts = got.hubAccounts || [];
  profileAccounts = got.accounts || {};

  // Tokens are created once and never change, so connected students keep working.
  if (!settings.ingestToken || !settings.readToken) {
    settings.ingestToken ||= token();
    settings.readToken ||= token();
    await save();
  }

  $("#hubUrl").value = settings.hubUrl || "";
  $("#templateUrl").value = settings.templateUrl || "";
  $("#hubMinutes").value = settings.hubMinutes;
  $("#interval").value = settings.intervalMinutes;
  $("#probe").value = settings.accountsToProbe;
  $("#delayMin").value = settings.perAccountDelayMin;
  $("#delayMax").value = settings.perAccountDelayMax;
  $("#notify").checked = !!settings.notify;
  $("#showAll").checked = !!settings.showAllMail;
  $("#feedEnabled").checked = settings.feedEnabled !== false;
  $("#domainsText").value = (settings.trustedDomains || []).join("\n");
  $("#rulesText").value = (settings.customRules || [])
    .map(r => [r.phrase, r.weight, r.reason, r.country || ""].join(" | ").replace(/ \| $/, "")).join("\n");

  renderRoster();
  renderSteps(got.meta || {});
  renderAccounts();
  wire();

  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== "local") return;
    if (c.hubAccounts) { hubAccounts = c.hubAccounts.newValue || []; renderAccounts(); }
    if (c.accounts) { profileAccounts = c.accounts.newValue || {}; renderAccounts(); }
    if (c.roster) { roster = c.roster.newValue || {}; renderAccounts(); }
    if (c.meta) renderSteps(c.meta.newValue || {});
  });
}

function wire() {
  $("#openPanel").addEventListener("click", () =>
    chrome.tabs.create({ url: chrome.runtime.getURL("src/panel.html?full=1") }));

  // connect
  $("#copyHub").addEventListener("click", e => copyScript(e.currentTarget, "hub.gs", {
    __INGEST_TOKEN__: settings.ingestToken, __READ_TOKEN__: settings.readToken,
  }));
  $("#copyConnector").addEventListener("click", e => copyScript(e.currentTarget, "connector.gs", {
    __HUB_URL__: settings.hubUrl, __INGEST_TOKEN__: settings.ingestToken,
  }));
  $("#saveHub").addEventListener("click", saveHub);
  $("#hubUrl").addEventListener("keydown", e => { if (e.key === "Enter") saveHub(); });
  $("#saveTemplate").addEventListener("click", saveTemplate);
  $("#templateUrl").addEventListener("keydown", e => { if (e.key === "Enter") saveTemplate(); });
  $("#copyCopyUrl").addEventListener("click", async e => {
    if (!$("#copyUrl").value) return;
    await copyText(e.currentTarget, $("#copyUrl").value, "Copy link");
  });
  $("#accFilter").addEventListener("input", renderAccounts);

  // roster
  $("#saveRoster").addEventListener("click", saveRoster);
  $("#rosterFile").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return;
    $("#rosterText").value = await f.text();
    e.target.value = "";
    hint("rosterHint", "File loaded. Review it, then Save.");
  });

  $("#saveDomains").addEventListener("click", saveDomains);
  $("#saveRules").addEventListener("click", saveRules);

  for (const id of ["hubMinutes", "interval", "probe", "delayMin", "delayMax"]) $("#" + id).addEventListener("change", saveChecking);
  for (const id of ["notify", "showAll", "feedEnabled"]) $("#" + id).addEventListener("change", saveChecking);

  $("#exportBtn").addEventListener("click", exportJson);
  $("#exportCsv").addEventListener("click", exportCsv);
  $("#clearItems").addEventListener("click", clearItems);
  $("#clearAll").addEventListener("click", clearAll);
}

// ---------- connect ---------------------------------------------------------
async function copyScript(btn, file, values) {
  let text = await (await fetch(`../apps-script/${file}`)).text();
  for (const [k, v] of Object.entries(values)) text = text.split(k).join(v || "");
  await copyText(btn, text, btn.textContent);
}

async function saveHub() {
  const url = $("#hubUrl").value.trim();
  const btn = $("#saveHub");
  btn.disabled = true; btn.textContent = "Checking…";
  let res;
  try { res = await chrome.runtime.sendMessage({ type: "testHub", url, token: settings.readToken }); }
  catch (_) { res = { ok: false, error: "Couldn’t reach the background service. Reload the extension." }; }
  btn.disabled = false; btn.textContent = "Connect";
  if (!res?.ok) { hint("hubHint", res?.error || "Couldn’t connect.", true, true); return; }
  const changed = settings.hubUrl !== url;
  settings.hubUrl = url.replace(/\/$/, "");
  await save();
  try {
    if (changed) await chrome.runtime.sendMessage({ type: "hubChanged" });
    await chrome.runtime.sendMessage({ type: "rescheduleAlarm" });
  } catch (_) {}
  hint("hubHint", `Hub connected. ${res.accounts} student account${res.accounts === 1 ? "" : "s"} so far.`, false, true);
  renderSteps({});
}

async function saveTemplate() {
  const raw = $("#templateUrl").value.trim();
  const id = (raw.match(/\/spreadsheets\/d\/([\w-]{20,})/) || [])[1];
  if (!id) { hint("templateHint", "Paste the Google Sheets link of your connector sheet.", true, true); return; }
  settings.templateUrl = `https://docs.google.com/spreadsheets/d/${id}/edit`;
  await save();
  $("#templateUrl").value = settings.templateUrl;
  hint("templateHint", "Saved. Use the link in step 3 for each student.", false, true);
  renderSteps({});
}

function renderSteps(meta) {
  const hubOk = !!settings.hubUrl;
  const id = (settings.templateUrl.match(/\/d\/([\w-]+)/) || [])[1];
  $("#step1").classList.toggle("done", hubOk);
  $("#step2").classList.toggle("locked", !hubOk);
  $("#step2").classList.toggle("done", hubOk && !!id);
  $("#step3").classList.toggle("locked", !(hubOk && id));
  $("#copyUrl").value = id ? `https://docs.google.com/spreadsheets/d/${id}/copy` : "";
  if (meta.hubError && hubOk) hint("hubHint", meta.hubError, true, true);
  $("#connectState").textContent = !hubOk ? "Not set up" : !id ? "Step 2 of 3" : "Ready";
}

function renderAccounts() {
  const q = $("#accFilter").value.trim().toLowerCase();
  const now = Date.now();
  const rows = new Map();
  for (const a of hubAccounts) {
    if (!a.account) continue;
    rows.set(a.account.toLowerCase(), { email: a.account.toLowerCase(), via: "hub", last: a.lastSync, count: a.count });
  }
  for (const a of Object.values(profileAccounts)) {
    if (!a.email || rows.has(a.email)) continue;
    rows.set(a.email, { email: a.email, via: "profile", last: a.lastSeen, status: a.status });
  }
  const list = [...rows.values()].map(r => ({ ...r, name: roster[r.email]?.name || "", country: roster[r.email]?.country || "" }))
    .filter(r => !q || `${r.name} ${r.email} ${COUNTRY_LABEL[r.country] || ""}`.toLowerCase().includes(q))
    .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));

  $("#accCount").textContent = rows.size ? `${rows.size} connected` : "";
  const box = $("#accList");
  if (!rows.size) { box.replaceChildren(h("div", "acc-empty", "No accounts yet. Connected students appear here within a minute.")); return; }
  if (!list.length) { box.replaceChildren(h("div", "acc-empty", "No accounts match.")); return; }

  box.replaceChildren(...list.map(r => {
    // Connectors check in at least hourly; flag anything silent for 2+ hours.
    const stale = r.via === "hub" ? now - r.last > 2 * 3600e3 : r.status !== "ok";
    const row = h("div", "acc" + (stale ? " stale" : ""));
    const mid = h("div");
    mid.append(h("div", "acc-name", r.name || r.email),
      h("div", "acc-sub", [r.name ? r.email : "", r.country ? COUNTRY_LABEL[r.country] : "", r.via === "profile" ? "this Chrome profile" : ""].filter(Boolean).join(" · ") || "Not in your student list"));
    const right = h("div", "acc-right",
      r.via === "hub"
        ? (stale ? `No sync for ${ago(r.last)}` : `Synced ${ago(r.last)} ago`) + (r.count ? ` · ${r.count} mails` : "")
        : stale ? "Signed out" : "Signed in here");
    row.append(h("span", "dot"), mid, right);
    return row;
  }));
}

// ---------- roster ----------------------------------------------------------
function renderRoster() {
  const lines = Object.entries(roster).map(([email, v]) =>
    [email, v.name || "", COUNTRY_LABEL[v.country] || ""].join(", ").replace(/, $/, ""));
  $("#rosterText").value = lines.join("\n");
  $("#rosterCount").textContent = lines.length ? `${lines.length} student${lines.length === 1 ? "" : "s"}` : "";
}
function parseRoster(text) {
  const out = {};
  let bad = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^"?e-?mail"?\s*[,\t]/i.test(line)) continue;
    const parts = splitCsv(line);
    const email = (parts.find(p => p.includes("@")) || "").trim().toLowerCase();
    if (!email) { bad++; continue; }
    const rest = parts.filter(p => p.trim().toLowerCase() !== email).map(p => p.trim());
    out[email] = { name: rest[0] || "", country: normaliseCountry(rest[1] || "") };
  }
  return { roster: out, bad };
}
function splitCsv(line) {
  const out = []; let cur = ""; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if ((c === "," || c === "\t" || c === ";") && !q) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
async function saveRoster() {
  const { roster: r, bad } = parseRoster($("#rosterText").value);
  roster = r;
  await chrome.storage.local.set({ roster });
  renderRoster();
  const n = Object.keys(roster).length;
  hint("rosterHint", `Saved ${n} student${n === 1 ? "" : "s"}${bad ? `. Skipped ${bad} line${bad === 1 ? "" : "s"} without an email.` : "."}`, bad > 0 && n === 0);
  reclassify();
  toast("Students saved");
}

// ---------- senders / keywords ---------------------------------------------
async function saveDomains() {
  settings.trustedDomains = $("#domainsText").value.split(/\r?\n/).map(s => s.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  await save();
  hint("domainsHint", `Saved ${settings.trustedDomains.length} domain${settings.trustedDomains.length === 1 ? "" : "s"}.`);
  reclassify();
}
async function saveRules() {
  const rules = [];
  let bad = 0;
  for (const raw of $("#rulesText").value.split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const [phrase, weight, reason, country] = line.split("|").map(s => (s || "").trim());
    if (!phrase) { bad++; continue; }
    rules.push({
      phrase: phrase.toLowerCase(),
      weight: Math.max(1, Math.min(10, parseInt(weight, 10) || 5)),
      reason: reason || phrase,
      country: country ? normaliseCountry(country) : null,
    });
  }
  settings.customRules = rules;
  await save();
  hint("rulesHint", `Saved ${rules.length} keyword${rules.length === 1 ? "" : "s"}${bad ? `. Skipped ${bad}.` : "."}`);
  reclassify();
}

// ---------- checking --------------------------------------------------------
async function saveChecking() {
  settings.hubMinutes = clamp($("#hubMinutes").value, 2, 60, 5);
  settings.intervalMinutes = clamp($("#interval").value, 10, 360, 45);
  settings.accountsToProbe = clamp($("#probe").value, 3, 20, 10);
  settings.perAccountDelayMin = clamp($("#delayMin").value, 200, 5000, 500);
  settings.perAccountDelayMax = Math.max(settings.perAccountDelayMin + 100, clamp($("#delayMax").value, 300, 8000, 1400));
  for (const [id, key] of [["hubMinutes", "hubMinutes"], ["interval", "intervalMinutes"], ["probe", "accountsToProbe"], ["delayMax", "perAccountDelayMax"]]) $("#" + id).value = settings[key];
  settings.notify = $("#notify").checked;
  settings.showAllMail = $("#showAll").checked;
  settings.feedEnabled = $("#feedEnabled").checked;
  await save();
  try { await chrome.runtime.sendMessage({ type: "rescheduleAlarm" }); } catch (_) {}
  toast("Saved");
}

// ---------- data ------------------------------------------------------------
async function exportJson() {
  const all = await chrome.storage.local.get(null);
  download(`relaybot-backup-${stamp()}.json`, JSON.stringify(all, null, 2), "application/json");
}
async function exportCsv() {
  const { items = {} } = await chrome.storage.local.get("items");
  const head = ["date", "student", "country", "account", "from", "subject", "priority", "reasons", "handled"];
  const rows = Object.values(items).sort((a, b) => (b.ts || 0) - (a.ts || 0)).map(m => [
    new Date(m.ts).toISOString(), roster[m.accountEmail]?.name || m.student, COUNTRY_LABEL[m.country] || m.country,
    m.accountEmail, m.fromEmail, m.subject, m.priority, (m.reasons || []).join("; "), m.handled ? "yes" : "no",
  ].map(csvCell).join(","));
  download(`relaybot-mail-${stamp()}.csv`, "﻿" + [head.join(","), ...rows].join("\n"), "text/csv");
}
async function clearItems() {
  if (!confirm("Clear all stored mail? Students, keywords and settings stay. Mail already in the hub will download again.")) return;
  const { meta = {} } = await chrome.storage.local.get("meta");
  await chrome.storage.local.set({ items: {}, meta: { ...meta, hubCursor: 1 } });
  try { chrome.action.setBadgeText({ text: "" }); } catch (_) {}
  try { chrome.runtime.sendMessage({ type: "scanNow" }); } catch (_) {}
  toast("Mail cleared");
}
async function clearAll() {
  if (!confirm("Reset relaybot.? This removes your student list, settings, hub connection and stored mail. Connected students will need the new hub script.")) return;
  await chrome.storage.local.clear();
  try { chrome.action.setBadgeText({ text: "" }); } catch (_) {}
  setTimeout(() => location.reload(), 200);
}

// ---------- helpers ---------------------------------------------------------
async function save() { await chrome.storage.local.set({ settings }); }
function reclassify() { try { chrome.runtime.sendMessage({ type: "reclassify" }); } catch (_) {} }
function token() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function copyText(btn, text, label) {
  try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; }
  catch (_) { btn.textContent = "Couldn’t copy"; }
  setTimeout(() => { btn.textContent = label; }, 1600);
}
function ago(ts) {
  if (!ts) return "a while";
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return "1 min";
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
function clamp(v, lo, hi, d) { v = parseInt(v, 10); if (Number.isNaN(v)) v = d; return Math.max(lo, Math.min(hi, v)); }
function csvCell(s) { s = String(s ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function stamp() { return new Date().toISOString().slice(0, 10); }
function hint(id, msg, isErr, sticky) {
  const e = $("#" + id);
  if (e.dataset.base === undefined) e.dataset.base = e.textContent;
  e.textContent = msg;
  e.classList.toggle("err", !!isErr);
  e.classList.toggle("ok", !isErr);
  if (sticky) return;
  setTimeout(() => {
    if (e.textContent !== msg) return;
    e.textContent = e.dataset.base;
    e.classList.remove("ok", "err");
  }, 4000);
}
let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 1800);
}
