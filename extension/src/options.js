// relaybot. — settings controller
import { normaliseCountry, COUNTRY_LABEL } from "./engine.js";
import { DEFAULTS } from "./storage.js";

const $ = s => document.querySelector(s);

let settings = {};
boot();

async function boot() {
  const got = await chrome.storage.local.get(["settings", "roster"]);
  settings = { ...DEFAULTS.settings, ...(got.settings || {}) };
  const roster = got.roster || {};

  // fields
  $("#interval").value = settings.intervalMinutes;
  $("#probe").value = settings.accountsToProbe;
  $("#delayMin").value = settings.perAccountDelayMin;
  $("#delayMax").value = settings.perAccountDelayMax;
  $("#notify").checked = !!settings.notify;
  $("#showAll").checked = !!settings.showAllMail;
  $("#fetchBodies").checked = settings.fetchBodies !== false;
  $("#domainsText").value = (settings.trustedDomains || []).join("\n");
  $("#rulesText").value = (settings.customRules || [])
    .map(r => `${r.phrase} | ${r.weight} | ${r.reason || ""} | ${r.country || ""}`).join("\n");

  renderRoster(roster);
  wire();
}

function renderRoster(roster) {
  const lines = Object.entries(roster).map(([email, v]) =>
    `${email}, ${v.name || ""}, ${COUNTRY_LABEL[v.country] || v.country || ""}`);
  $("#rosterText").value = lines.join("\n");
  $("#rosterCount").textContent = lines.length ? `${lines.length} students` : "";
}

function wire() {
  $("#openPanel").addEventListener("click", () =>
    chrome.tabs.create({ url: chrome.runtime.getURL("src/panel.html?full=1") }));

  $("#saveRoster").addEventListener("click", saveRoster);
  $("#rosterFile").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return;
    $("#rosterText").value = await f.text();
    e.target.value = "";
    hint("rosterHint", "File loaded. Review it, then Save.");
  });

  $("#saveDomains").addEventListener("click", saveDomains);
  $("#saveRules").addEventListener("click", saveRules);

  // scanning settings autosave on change
  for (const id of ["interval", "probe", "delayMin", "delayMax"]) {
    $("#" + id).addEventListener("change", saveScanning);
  }
  for (const id of ["notify", "showAll", "fetchBodies"]) {
    $("#" + id).addEventListener("change", saveScanning);
  }

  $("#exportBtn").addEventListener("click", exportJson);
  $("#exportCsv").addEventListener("click", exportCsv);
  $("#clearItems").addEventListener("click", clearItems);
  $("#clearAll").addEventListener("click", clearAll);
}

// ---------- roster ----------------------------------------------------------
function parseRoster(text) {
  const roster = {};
  let bad = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^email\s*,\s*name/i.test(line)) continue; // skip header
    const parts = splitCsvLine(line);
    const email = (parts[0] || "").trim().toLowerCase();
    if (!email || !email.includes("@")) { bad++; continue; }
    const name = (parts[1] || "").trim();
    const country = normaliseCountry(parts[2] || "");
    roster[email] = { name, country };
  }
  return { roster, bad };
}
function splitCsvLine(line) {
  // handles simple quoted fields
  const out = []; let cur = ""; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if ((c === "," || c === "\t") && !q) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
async function saveRoster() {
  const { roster, bad } = parseRoster($("#rosterText").value);
  await chrome.storage.local.set({ roster });
  renderRoster(roster);
  const n = Object.keys(roster).length;
  hint("rosterHint", `Saved ${n} student${n === 1 ? "" : "s"}${bad ? ` · ${bad} line(s) skipped` : ""}`, !!bad && n === 0);
  await rescan();
  toast("Students saved");
}

// ---------- domains / rules -------------------------------------------------
async function saveDomains() {
  const domains = $("#domainsText").value.split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(Boolean);
  settings.trustedDomains = domains;
  await chrome.storage.local.set({ settings });
  hint("domainsHint", `Saved ${domains.length} domain(s)`);
  await rescan();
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
      weight: Math.max(1, Math.min(10, parseInt(weight) || 5)),
      reason: reason || phrase,
      country: country ? normaliseCountry(country) : null,
    });
  }
  settings.customRules = rules;
  await chrome.storage.local.set({ settings });
  hint("rulesHint", `Saved ${rules.length} keyword(s)${bad ? ` · ${bad} skipped` : ""}`);
  await rescan();
}

// ---------- scanning --------------------------------------------------------
async function saveScanning() {
  settings.intervalMinutes = clamp($("#interval").value, 10, 360, 45);
  settings.accountsToProbe = clamp($("#probe").value, 5, 120, 40);
  settings.perAccountDelayMin = clamp($("#delayMin").value, 200, 5000, 500);
  settings.perAccountDelayMax = Math.max(settings.perAccountDelayMin + 100, clamp($("#delayMax").value, 300, 8000, 1400));
  $("#delayMax").value = settings.perAccountDelayMax;
  settings.notify = $("#notify").checked;
  settings.showAllMail = $("#showAll").checked;
  settings.fetchBodies = $("#fetchBodies").checked;
  await chrome.storage.local.set({ settings });
  try { await chrome.runtime.sendMessage({ type: "rescheduleAlarm" }); } catch (_) {}
  toast("Saved");
}

// ---------- data ------------------------------------------------------------
async function exportJson() {
  const all = await chrome.storage.local.get(null);
  download(`relaybot-backup-${stamp()}.json`, JSON.stringify(all, null, 2), "application/json");
}
async function exportCsv() {
  const got = await chrome.storage.local.get("items");
  const items = Object.values(got.items || {}).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const head = ["date", "student", "country", "account", "from", "subject", "priority", "reasons", "handled"];
  const rows = items.map(m => [
    new Date(m.ts).toISOString(), m.student, COUNTRY_LABEL[m.country] || m.country,
    m.accountEmail, m.fromEmail, m.subject, m.priority, (m.reasons || []).join("; "), m.handled ? "yes" : "no",
  ].map(csvCell).join(","));
  download(`relaybot-mail-${stamp()}.csv`, [head.join(","), ...rows].join("\n"), "text/csv");
}
async function clearItems() {
  if (!confirm("Clear all scanned mail? Your students, keywords and settings stay.")) return;
  await chrome.storage.local.set({ items: {} });
  try { chrome.action.setBadgeText({ text: "" }); } catch (_) {}
  toast("Scanned mail cleared");
}
async function clearAll() {
  if (!confirm("Reset everything — students, settings and scanned mail? This can’t be undone.")) return;
  await chrome.storage.local.clear();
  try { chrome.action.setBadgeText({ text: "" }); } catch (_) {}
  setTimeout(() => location.reload(), 300);
}

// ---------- helpers ---------------------------------------------------------
async function rescan() { try { await chrome.runtime.sendMessage({ type: "scanNow" }); } catch (_) {} }
function clamp(v, lo, hi, dflt) { v = parseInt(v); if (Number.isNaN(v)) v = dflt; return Math.max(lo, Math.min(hi, v)); }
function csvCell(s) { s = String(s ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function stamp() { return new Date().toISOString().slice(0, 10); }
function hint(id, msg, isErr) {
  const e = $("#" + id);
  if (e.dataset.base === undefined) e.dataset.base = e.textContent;
  e.textContent = msg;
  e.classList.toggle("err", !!isErr);
  e.classList.toggle("ok", !isErr);
  setTimeout(() => {
    if (e.textContent !== msg) return;
    e.textContent = e.dataset.base;
    e.classList.remove("ok", "err");
  }, 4000);
}
let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 1800);
}
