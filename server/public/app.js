// relaybot. dashboard
const $ = s => document.querySelector(s);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const COUNTRIES = [
  ["", "No country"], ["uk", "United Kingdom"], ["italy", "Italy"], ["malta", "Malta"], ["europe", "Europe (other)"],
  ["usa", "USA"], ["canada", "Canada"], ["australia", "Australia"], ["newzealand", "New Zealand"],
  ["malaysia", "Malaysia"], ["southkorea", "South Korea"], ["japan", "Japan"], ["other", "Other"],
];
const COUNTRY = Object.fromEntries(COUNTRIES);
const STALE_MS = 2 * 3600e3; // connectors check in at least hourly
const PAGE = 150;

const state = { accounts: [], filter: "all", search: "", editing: null, shown: PAGE, settings: null, ingestToken: "", serverUrl: "" };

// ---------- api ----------
async function api(path, { method = "GET", body } = {}) {
  const r = await fetch(path, {
    method, credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data;
  try { data = await r.json(); } catch (_) { data = { ok: false, error: `The server replied with HTTP ${r.status}.` }; }
  if (r.status === 401 && path !== "/api/login") { showLogin(); throw new Error(data.error); }
  if (!data.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

// ---------- boot ----------
boot();
async function boot() {
  wire();
  try {
    const s = await api("/api/login");
    s.signedIn ? showApp() : showLogin();
  } catch (e) {
    showLogin(e.message);
  }
}

function showLogin(msg) {
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#loginErr").textContent = msg || "";
  $("#password").focus();
}

async function showApp() {
  $("#login").hidden = true;
  $("#app").hidden = false;
  route();
  await Promise.all([loadAccounts(), loadSettings()]);
}

function wire() {
  $("#loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = $("#loginBtn");
    btn.disabled = true; btn.textContent = "Signing in…"; $("#loginErr").textContent = "";
    try {
      await api("/api/login", { method: "POST", body: { password: $("#password").value } });
      $("#password").value = "";
      await showApp();
    } catch (err) {
      $("#loginErr").textContent = err.message;
      $("#password").select();
    } finally {
      btn.disabled = false; btn.textContent = "Sign in";
    }
  });
  $("#signOut").addEventListener("click", async () => {
    try { await api("/api/login", { method: "DELETE" }); } catch (_) {}
    showLogin();
  });
  window.addEventListener("hashchange", route);

  // students
  $("#search").addEventListener("input", e => { state.search = e.target.value.trim().toLowerCase(); state.shown = PAGE; renderList(); });
  $("#filter").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    state.filter = b.dataset.f; state.shown = PAGE;
    for (const c of $("#filter").children) c.classList.toggle("active", c === b);
    renderList();
  });
  $("#addBtn").addEventListener("click", () => { $("#addBox").hidden = !$("#addBox").hidden; if (!$("#addBox").hidden) $("#addText").focus(); });
  $("#addCancel").addEventListener("click", () => { $("#addBox").hidden = true; });
  $("#addSave").addEventListener("click", importStudents);

  // connect
  $("#copyConnector").addEventListener("click", copyConnector);
  $("#saveTemplate").addEventListener("click", saveTemplate);
  $("#templateUrl").addEventListener("keydown", e => { if (e.key === "Enter") saveTemplate(); });
  $("#copyCopyUrl").addEventListener("click", e => $("#copyUrl").value && copy(e.currentTarget, $("#copyUrl").value));
  $("#copyServer").addEventListener("click", e => copy(e.currentTarget, state.serverUrl));
  $("#refreshIngest").addEventListener("click", async () => {
    try { const d = await api("/api/settings"); renderIngest(d.lastIngest); await loadAccounts(); } catch (err) { toast(err.message); }
  });
  $("#checkShare").addEventListener("click", async e => {
    const b = e.currentTarget; b.disabled = true; b.textContent = "Checking…";
    try { const d = await api("/api/settings?check=1"); state.templateStatus = d.templateStatus; renderSteps(); if (d.templateStatus === "shared") toast("Shared correctly. Students can copy it now."); }
    catch (err) { toast(err.message); }
    b.disabled = false; b.textContent = "Check again";
  });

  // settings
  $("#keepDays").addEventListener("change", async e => {
    try { await saveSettings({ keepDays: Number(e.target.value) }); toast("Saved"); } catch (err) { toast(err.message); }
  });
  $("#saveDomains").addEventListener("click", async () => {
    const list = $("#domains").value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    try { await saveSettings({ trustedDomains: list }); hint("domainsHint", `Saved ${list.length} domain${list.length === 1 ? "" : "s"}. Re-checking mail…`); await recheck("domainsHint"); }
    catch (err) { hint("domainsHint", err.message, true); }
  });
  $("#saveRules").addEventListener("click", async () => {
    const rules = [];
    for (const line of $("#rules").value.split(/\r?\n/)) {
      const [phrase, weight, reason, country] = line.split("|").map(s => (s || "").trim());
      if (phrase) rules.push({ phrase, weight: Number(weight) || 5, reason: reason || phrase, country: country || null });
    }
    try { await saveSettings({ customRules: rules }); hint("rulesHint", `Saved ${rules.length} keyword${rules.length === 1 ? "" : "s"}. Re-checking mail…`); await recheck("rulesHint"); }
    catch (err) { hint("rulesHint", err.message, true); }
  });
}

function route() {
  const tab = (location.hash.slice(1) || "students").replace(/[^a-z]/g, "");
  const known = ["students", "connect", "settings"].includes(tab) ? tab : "students";
  for (const t of ["students", "connect", "settings"]) $(`#tab-${t}`).hidden = t !== known;
  for (const a of $("#tabs").children) a.classList.toggle("active", a.dataset.tab === known);
}

// ---------- students ----------
async function loadAccounts() {
  const d = await api("/api/accounts");
  state.accounts = d.accounts;
  renderList();
}

const displayName = a => a.name || a.auto_name || "";
const statusOf = a => !a.last_sync ? "waiting" : Date.now() - a.last_sync > STALE_MS ? "stale" : "ok";

function renderList() {
  const all = state.accounts;
  const counts = { all: all.length, on: 0, off: 0, stale: 0, waiting: 0 };
  for (const a of all) {
    counts[a.enabled ? "on" : "off"]++;
    const s = statusOf(a);
    if (a.enabled && s === "stale") counts.stale++;
    if (s === "waiting") counts.waiting++;
  }
  for (const b of $("#filter").children) {
    b.replaceChildren(b.textContent.replace(/\d+$/, "").trim(), h("span", "n", String(counts[b.dataset.f])));
  }
  $("#summary").textContent = !all.length ? "No students yet. Add them here, or connect them from the Connect tab."
    : [`${all.length} student${all.length === 1 ? "" : "s"}`, `${counts.on} on`,
       counts.off && `${counts.off} off`, counts.stale && `${counts.stale} not syncing`, counts.waiting && `${counts.waiting} waiting to connect`]
      .filter(Boolean).join(" · ");

  const list = all.filter(a => {
    const s = statusOf(a);
    if (state.filter === "on" && !a.enabled) return false;
    if (state.filter === "off" && a.enabled) return false;
    if (state.filter === "stale" && !(a.enabled && s === "stale")) return false;
    if (state.filter === "waiting" && s !== "waiting") return false;
    if (!state.search) return true;
    return `${displayName(a)} ${a.email} ${COUNTRY[a.country] || ""}`.toLowerCase().includes(state.search);
  });

  const box = $("#list");
  if (!list.length) {
    box.replaceChildren(h("div", "empty-row", all.length ? "No students match." : "Students appear here as soon as they connect, or add them above."));
    return;
  }
  const rows = list.slice(0, state.shown).map(row);
  if (list.length > state.shown) {
    const more = h("div", "more-row");
    const b = h("button", "btn", `Show ${Math.min(PAGE, list.length - state.shown)} more`);
    b.onclick = () => { state.shown += PAGE; renderList(); };
    more.append(b);
    rows.push(more);
  }
  box.replaceChildren(...rows);
}

function row(a) {
  const r = h("div", "st" + (a.enabled ? "" : " off"));
  const sw = h("input", "switch");
  sw.type = "checkbox"; sw.checked = a.enabled;
  sw.title = a.enabled ? "On: their mail shows in relaybot. Click to turn off." : "Off: their mail is hidden. Click to turn on.";
  sw.setAttribute("aria-label", `${displayName(a) || a.email}: ${a.enabled ? "on" : "off"}`);
  sw.addEventListener("change", () => update(a.email, { enabled: sw.checked }, sw.checked ? "Turned on" : "Turned off"));

  const main = h("div", "st-main");
  const name = h("div", "st-name" + (displayName(a) ? "" : " unnamed"));
  name.append(h("span", null, displayName(a) || a.email.split("@")[0]));
  if (a.country) name.append(h("span", "c", `(${COUNTRY[a.country] || a.country})`));
  main.append(name, h("div", "st-sub", a.email));

  const right = h("div", "st-right");
  const s = statusOf(a);
  const status = h("span", "st-status " + s,
    s === "waiting" ? "Waiting to connect"
      : `${s === "stale" ? "No sync for" : "Synced"} ${ago(a.last_sync)}${s === "stale" ? "" : " ago"} · ${a.mail_count ? `${a.mail_count} mail${a.mail_count === 1 ? "" : "s"}` : `no mail in the last ${state.settings?.keepDays || 10} days`}`);
  const edit = h("button", "btn", state.editing === a.email ? "Close" : "Edit");
  edit.onclick = () => { state.editing = state.editing === a.email ? null : a.email; renderList(); };
  right.append(status, edit);
  r.append(sw, main, right);

  if (state.editing === a.email) r.append(editor(a));
  return r;
}

function editor(a) {
  const box = h("div", "st-edit");
  const name = h("input", "input");
  name.value = a.name; name.placeholder = a.auto_name || "Student’s name";
  const sel = h("select", "input");
  for (const [k, label] of COUNTRIES) { const o = h("option", null, label); o.value = k; sel.append(o); }
  sel.value = a.country || "";
  const save = h("button", "btn solid", "Save");
  save.onclick = () => update(a.email, { name: name.value, country: sel.value }, "Saved").then(() => { state.editing = null; renderList(); });
  name.addEventListener("keydown", e => { if (e.key === "Enter") save.click(); });
  const remove = h("button", "btn danger", "Remove");
  remove.onclick = async () => {
    const who = displayName(a) || a.email;
    if (!confirm(`Remove ${who} and all their mail from relaybot.?\n\nIf their connector is still set up, they’ll come back with their next mail. To pause them instead, use the on/off switch.`)) return;
    try { const d = await api("/api/accounts", { method: "POST", body: { action: "remove", email: a.email } }); state.accounts = d.accounts; state.editing = null; renderList(); toast(`Removed ${who}`); }
    catch (err) { toast(err.message); }
  };
  box.append(name, sel, save, h("span", "spacer"), remove);
  if (a.auto_name && !a.name) box.append(h("div", "from", `“${a.auto_name}” was picked up from their mail. Type a name to replace it.`));
  setTimeout(() => name.focus(), 0);
  return box;
}

async function update(email, patch, msg) {
  try {
    const d = await api("/api/accounts", { method: "POST", body: { action: "update", email, ...patch } });
    state.accounts = d.accounts;
    renderList();
    toast(msg);
  } catch (err) {
    toast(err.message);
    renderList();
  }
}

async function importStudents() {
  const students = [];
  let bad = 0;
  for (const raw of $("#addText").value.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^"?e-?mail"?\s*[,\t;]/i.test(line)) continue;
    const parts = splitCsv(line).map(p => p.trim());
    const email = (parts.find(p => p.includes("@")) || "").toLowerCase();
    if (!email) { bad++; continue; }
    const rest = parts.filter(p => p.toLowerCase() !== email);
    students.push({ email, name: rest[0] || "", country: rest[1] || "" });
  }
  if (!students.length) { hint("addHint", "Add at least one line with an email address.", true); return; }
  try {
    const d = await api("/api/accounts", { method: "POST", body: { action: "import", students } });
    state.accounts = d.accounts;
    renderList();
    $("#addText").value = "";
    $("#addBox").hidden = true;
    toast(`Saved ${d.saved} student${d.saved === 1 ? "" : "s"}${bad ? ` · skipped ${bad} line${bad === 1 ? "" : "s"}` : ""}`);
  } catch (err) { hint("addHint", err.message, true); }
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

// ---------- connect + settings ----------
async function loadSettings() {
  const d = await api("/api/settings?check=1");
  state.settings = d.settings;
  state.templateStatus = d.templateStatus;
  renderIngest(d.lastIngest);
  state.ingestToken = d.ingestToken;
  state.serverUrl = d.serverUrl;
  $("#serverUrl").textContent = d.serverUrl;
  $("#templateUrl").value = d.settings.templateUrl || "";
  $("#keepDays").value = d.settings.keepDays;
  $("#domains").value = (d.settings.trustedDomains || []).join("\n");
  $("#rules").value = (d.settings.customRules || []).map(r => [r.phrase, r.weight, r.reason, r.country || ""].join(" | ").replace(/ \| $/, "")).join("\n");
  renderSteps();
}

function renderIngest(li) {
  if (!li) {
    $("#ingestTitle").textContent = "No student has reached this server yet";
    $("#ingestDetail").textContent = "After you connect a student, click Refresh. If it still says this, open the student’s copy › Extensions › Apps Script and check it’s the latest connector script (see step 1).";
    return;
  }
  $("#ingestTitle").textContent = `${li.account}, ${ago(li.at)} ago`;
  const parts = [];
  parts.push(li.received ? `${li.received} mail${li.received === 1 ? "" : "s"} received` : "Check-in, no new mail");
  if (li.stored) parts.push(`${li.stored} saved`);
  if (li.skipped) parts.push(`${li.skipped} older than ${state.settings?.keepDays || 10} days skipped`);
  $("#ingestDetail").textContent = parts.join(" · ");
}

function renderSteps() {
  const id = ((state.settings?.templateUrl || "").match(/\/d\/([\w-]+)/) || [])[1];
  const st = id ? state.templateStatus : "none";
  // "unknown" = Google couldn't be asked; don't block in that case.
  const usable = !!id && st !== "private" && st !== "missing";
  $("#step1").classList.toggle("done", usable && st === "shared");
  $("#step2").classList.toggle("locked", !usable);
  $("#copyUrl").value = usable ? `https://docs.google.com/spreadsheets/d/${id}/copy` : "";
  $("#copyUrl").placeholder = !id ? "Finish step 1 to get the link" : "Share the sheet in step 1 to get the link";
  const warn = $("#shareWarn");
  warn.hidden = !(st === "private" || st === "missing");
  if (st === "missing") {
    $("#shareWarnTitle").textContent = "That sheet doesn’t exist";
    $("#shareWarnText").textContent = "Google can’t find a sheet at that link. It may have been deleted. Copy the link again from the sheet’s Share button and paste it above.";
  } else {
    $("#shareWarnTitle").textContent = "This sheet isn’t shared yet";
    $("#shareWarnText").textContent = "Students can’t copy it, so they’ll see “You need access”. In your own account, open the sheet and:";
  }
  warn.querySelector("ol").hidden = st === "missing";
}

async function copyConnector(e) {
  const btn = e.currentTarget;
  try {
    let text = await (await fetch("connector.gs", { cache: "no-store" })).text();
    text = text.split("__SERVER_URL__").join(state.serverUrl).split("__INGEST_TOKEN__").join(state.ingestToken);
    await copy(btn, text);
  } catch (err) { toast(err.message); }
}

async function saveTemplate() {
  try {
    await saveSettings({ templateUrl: $("#templateUrl").value.trim() });
    $("#templateUrl").value = state.settings.templateUrl;
    const st = state.templateStatus;
    if (st === "shared") hint("templateHint", "Saved and shared correctly. Use the link in step 2 for each student.");
    else if (st === "private" || st === "missing") hint("templateHint", "Saved, but students can’t use it yet. See below.", true);
    else hint("templateHint", "Saved. Couldn’t confirm the sharing setting with Google; make sure it’s “Anyone with the link”.");
  } catch (err) { hint("templateHint", err.message, true); }
}

async function saveSettings(patch) {
  const d = await api("/api/settings", { method: "POST", body: patch });
  state.settings = d.settings;
  if ("templateStatus" in d) state.templateStatus = d.templateStatus;
  $("#keepDays").value = d.settings.keepDays;
  renderSteps();
}

async function recheck(hintId) {
  let after = "", checked = 0;
  for (let i = 0; i < 200; i++) {
    const d = await api("/api/settings", { method: "POST", body: { reclassify: true, after } });
    checked += d.checked; after = d.after;
    if (d.done) break;
  }
  hint(hintId, `Saved. Re-checked ${checked} mail${checked === 1 ? "" : "s"}.`);
}

// ---------- helpers ----------
function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return "1 min";
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
async function copy(btn, text) {
  const label = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; }
  catch (_) { btn.textContent = "Couldn’t copy"; }
  setTimeout(() => { btn.textContent = label; }, 1600);
}
function hint(id, msg, isErr) {
  const e = $("#" + id);
  if (e.dataset.base === undefined) e.dataset.base = e.textContent;
  e.textContent = msg;
  e.classList.toggle("err", !!isErr);
  e.classList.toggle("ok", !isErr);
}
let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2000);
}
