/**
 * PortalWatch text rules (spec §4.8): normalising a watched area's text,
 * ignoring noise, deciding health and eligibility, and proposing (never
 * applying) a case status. Pure functions, so every gate is unit-tested.
 */
import type { CaseStatus } from '../../repositories/db';

export interface IgnoreOptions {
  /** Drop clock times, dates and "5 minutes ago" style text. */
  timesAndDates: boolean;
  /** Literal phrases to drop (case-insensitive). No regular expressions: they could hang the browser. */
  phrases: string[];
}

export const DEFAULT_IGNORE: IgnoreOptions = { timesAndDates: true, phrases: [] };

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const TIME_PATTERNS = [
  /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?\b/gi,
  /\b\d{1,2}\s*[ap]\.?m\.?\b/gi,
  /\b\d{4}-\d{2}-\d{2}(?:t[\d:.]+z?)?\b/gi,
  /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g,
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\.?,?\\s+\\d{2,4}\\b`, 'gi'),
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{2,4}\\b`, 'gi'),
  /\b\d+\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)\s+ago\b/gi,
  /\b(?:just now|today|yesterday)\b/gi,
  /\b(?:gmt|utc)(?:[+-]\d{1,2}(?::?\d{2})?)?\b/gi,
];

export const MAX_WATCH_TEXT = 5000;

export function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function normalize(text: string, ignore: IgnoreOptions = DEFAULT_IGNORE): string {
  let s = text.slice(0, MAX_WATCH_TEXT * 2);
  if (ignore.timesAndDates) for (const re of TIME_PATTERNS) s = s.replace(re, ' ');
  for (const p of ignore.phrases) {
    const phrase = collapse(p);
    if (!phrase) continue;
    const lower = phrase.toLowerCase();
    let i = s.toLowerCase().indexOf(lower);
    while (i >= 0) {
      s = s.slice(0, i) + ' ' + s.slice(i + phrase.length);
      i = s.toLowerCase().indexOf(lower);
    }
  }
  // Brackets left empty by the removals above, e.g. "(updated 10:42)" -> "(updated )" stays, "(10:42)" -> "".
  s = s.replace(/[([]\s*[,.;:·|/\u2013\u2014-]*\s*[)\]]/g, ' ');
  return collapse(s).slice(0, MAX_WATCH_TEXT);
}

// ---------- health and scheduling ----------

export type StoredHealth = 'new' | 'ok' | 'changed' | 'login_required' | 'selector_missing' | 'not_open' | 'no_access' | 'error';
export type Health = StoredHealth | 'paused' | 'stale' | 'locked';

export const HEALTH_LABELS: Record<Health, string> = {
  new: 'Not checked yet',
  ok: 'No change',
  changed: 'Changed',
  login_required: 'Login required',
  selector_missing: 'Area not found',
  not_open: 'Page not open',
  no_access: 'No site access',
  error: 'Check failed',
  paused: 'Paused',
  stale: 'Stale',
  locked: 'Vault locked',
};

export const DEFAULT_INTERVAL_MIN = 15;
export const MIN_INTERVAL_MIN = 15;
export const MAX_INTERVAL_MIN = 24 * 60;
/** Never check the same site more than once per minute, whatever the rules say. */
export const ORIGIN_GAP_MS = import.meta.env?.MODE === 'e2e' ? 1000 : 60_000;

export function clampInterval(min: number): number {
  return Math.min(MAX_INTERVAL_MIN, Math.max(MIN_INTERVAL_MIN, Math.round(min || DEFAULT_INTERVAL_MIN)));
}

/** Next time a rule may be checked: the interval, doubled for each failure in a row (capped at a day). */
export function nextEligible(lastChecked: number, intervalMin: number, failures: number): number {
  const factor = 2 ** Math.min(Math.max(failures, 0), 6);
  return lastChecked + Math.min(clampInterval(intervalMin) * 60_000 * factor, MAX_INTERVAL_MIN * 60_000);
}

/** What the rules table shows. "Stale" = enabled, last good check older than three intervals. */
export function displayHealth(r: { enabled: boolean; health: StoredHealth; lastChecked: string; interval: number }, now: number, locked = false): Health {
  if (!r.enabled) return 'paused';
  if (locked) return 'locked';
  if (r.lastChecked && (r.health === 'ok' || r.health === 'changed' || r.health === 'not_open')) {
    if (now - Date.parse(r.lastChecked) > 3 * clampInterval(r.interval) * 60_000) return 'stale';
  }
  return r.health;
}

// ---------- evaluating a snapshot ----------

export type Snapshot =
  | { kind: 'ok'; text: string }
  | { kind: 'selector_missing'; login: boolean }
  | { kind: 'not_open' }
  | { kind: 'no_access' }
  | { kind: 'error'; message: string };

export interface RuleState {
  baselineHash: string;
  baselineText: string;
  lastHash: string;
  lastText: string;
  failures: number;
}

export interface Evaluation {
  health: StoredHealth;
  state: RuleState;
  /** Set only when the text changed from what was last seen: one alert per change. */
  change?: { before: string; after: string };
  /** Whether lastChecked should move (a real reading happened). */
  checked: boolean;
}

export function evaluate(state: RuleState, snap: Snapshot, hash: (s: string) => string, ignore: IgnoreOptions): Evaluation {
  switch (snap.kind) {
    case 'not_open':
      return { health: 'not_open', state, checked: false };
    case 'no_access':
      return { health: 'no_access', state, checked: false };
    case 'error':
      return { health: 'error', state: { ...state, failures: state.failures + 1 }, checked: true };
    case 'selector_missing':
      // A login page or a redesigned page is never read as a status change.
      return { health: snap.login ? 'login_required' : 'selector_missing', state: { ...state, failures: state.failures + 1 }, checked: true };
    case 'ok': {
      const text = normalize(snap.text, ignore);
      const h = hash(text);
      if (!state.baselineHash) {
        return { health: 'ok', state: { baselineHash: h, baselineText: text, lastHash: h, lastText: text, failures: 0 }, checked: true };
      }
      const next: RuleState = { ...state, lastHash: h, lastText: text, failures: 0 };
      if (h === state.lastHash) return { health: h === state.baselineHash ? 'ok' : 'changed', state: next, checked: true };
      if (h === state.baselineHash) return { health: 'ok', state: next, checked: true };
      return { health: 'changed', state: next, change: { before: state.lastText, after: text }, checked: true };
    }
  }
}

// ---------- proposing a case status ----------

const STATUS_HINTS: { re: RegExp; status: CaseStatus; reason: string }[] = [
  { re: /\b(reject|refus|declin|unsuccessful|not (?:been )?successful|withdrawn)/i, status: 'decided', reason: 'mentions a refusal' },
  { re: /\b(offer|accepted|admitted|admission granted|approved|granted|visa issued|congratulations)/i, status: 'decided', reason: 'mentions an offer or approval' },
  { re: /\binterview/i, status: 'awaiting', reason: 'mentions an interview' },
  { re: /\b(action required|incomplete|missing|additional (?:documents|information)|request for)/i, status: 'in_progress', reason: 'asks for something' },
  { re: /\b(under review|in review|being reviewed|processing|in progress|assessment|pending|awaiting)/i, status: 'awaiting', reason: 'says it is being reviewed' },
  { re: /\b(submitted|received)/i, status: 'submitted', reason: 'says the application was received' },
];

/** A suggestion for the person to review; ARGES never changes a case by itself. */
export function suggestStatus(text: string): { status: CaseStatus; reason: string } | null {
  for (const h of STATUS_HINTS) if (h.re.test(text)) return { status: h.status, reason: h.reason };
  return null;
}
