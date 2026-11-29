// relaybot. — storage layer over chrome.storage.local
import { DEFAULT_TRUSTED_DOMAINS } from "./engine.js";

export const DEFAULTS = {
  settings: {
    intervalMinutes: 45,       // how often a full scan cycle runs
    accountsToProbe: 40,       // how far past the last known account we probe for new logins
    perAccountDelayMin: 500,   // ms, jitter floor between accounts (be gentle on Google)
    perAccountDelayMax: 1400,  // ms, jitter ceiling
    notify: true,              // desktop notifications for new High-priority mail
    showAllMail: true,         // keep non-flagged mail too (filterable), vs important-only
    fetchBodies: true,         // best-effort full-body fetch when a mail is opened
    trustedDomains: DEFAULT_TRUSTED_DOMAINS.slice(),
    customRules: [],           // [{phrase, weight, reason, country}]
  },
  roster: {},                  // emailLower -> { name, country }
  accounts: {},                // index(string) -> { email, status, lastSeen }
  items: {},                   // id -> mail object
  meta: { lastScan: 0, scanning: false, lastError: "" },
};

export async function getAll() {
  const got = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const out = {};
  for (const k of Object.keys(DEFAULTS)) {
    out[k] = got[k] === undefined ? structuredClone(DEFAULTS[k]) : got[k];
  }
  // Backfill any newly-added settings keys.
  out.settings = { ...DEFAULTS.settings, ...out.settings };
  return out;
}

export async function get(key) {
  const got = await chrome.storage.local.get(key);
  if (got[key] === undefined) return structuredClone(DEFAULTS[key]);
  if (key === "settings") return { ...DEFAULTS.settings, ...got[key] };
  return got[key];
}

export async function set(obj) {
  await chrome.storage.local.set(obj);
}

export function onChange(cb) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") cb(changes);
  });
}
