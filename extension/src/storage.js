// relaybot. — storage layer over chrome.storage.local
import { DEFAULT_TRUSTED_DOMAINS } from "./engine.js";

export const DEFAULTS = {
  settings: {
    hubUrl: "",                // Web app URL of the relaybot. hub (apps-script/hub.gs)
    readToken: "",             // token the extension uses to read the hub
    ingestToken: "",           // token student connectors use to write to the hub
    templateUrl: "",           // the shared connector sheet students copy
    hubMinutes: 5,             // how often to pull new mail from the hub
    feedEnabled: true,         // also check Gmail accounts signed into this Chrome profile
    intervalMinutes: 45,       // how often this profile's Gmail accounts are checked
    accountsToProbe: 10,       // how far past the last known account we look for new logins
    perAccountDelayMin: 500,   // ms, jitter floor between accounts (be gentle on Google)
    perAccountDelayMax: 1400,  // ms, jitter ceiling
    notify: true,              // desktop notifications for new High-priority mail
    showAllMail: true,         // keep non-flagged mail too (filterable), vs important-only
    trustedDomains: DEFAULT_TRUSTED_DOMAINS.slice(),
    customRules: [],           // [{phrase, weight, reason, country}]
  },
  roster: {},                  // emailLower -> { name, country }
  accounts: {},                // this profile: index(string) -> { email, status, lastSeen }
  hubAccounts: [],             // from the hub: [{ account, lastSync, count, connected }]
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
