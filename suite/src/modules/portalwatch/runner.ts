/**
 * PortalWatch checks (spec §4.8). Runs from the background alarm (once a
 * minute) and from "Check now". A rule is read only when:
 *   - it is enabled (paused rules are never checked),
 *   - its next eligible time has passed (interval, doubled after failures),
 *   - no other rule of the same site was read in the last minute,
 *   - ARGES has the user's permission for that site, and
 *   - the page is already open in a tab. ARGES never opens, reloads or logs
 *     in to a page, so monitoring works only while the browser is open.
 * Checks need the vault unlocked; while it is locked nothing is read.
 */
import { browser } from 'wxt/browser';
import { evaluate, nextEligible, ORIGIN_GAP_MS, suggestStatus, type Snapshot } from './normalize';
import { snapshotInPage } from './page';
import { textHash, WatchRules, type WatchEvent, type WatchRule } from './rules';

export interface WatchDeps {
  rules: WatchRules;
  now: () => number;
  hasAccess(origin: string): Promise<boolean>;
  /** Reads the watched area from an open tab showing that page, or reports not_open. */
  read(rule: WatchRule): Promise<Snapshot>;
  notify(rule: WatchRule, event: WatchEvent): Promise<void>;
  /** Per-origin time of the last read, kept across runs. */
  lastOriginRead: Map<string, number>;
}

export interface RunSummary {
  checked: string[];
  skipped: { id: string; reason: 'paused' | 'not_due' | 'origin_throttled' }[];
  events: WatchEvent[];
}

export async function runChecks(deps: WatchDeps, opts: { onlyRuleId?: string; force?: boolean } = {}): Promise<RunSummary> {
  const now = deps.now();
  const all = await deps.rules.list();
  const summary: RunSummary = { checked: [], skipped: [], events: [] };
  const rules = all.filter((r) => !opts.onlyRuleId || r.id === opts.onlyRuleId).sort((a, b) => a.nextEligibleAt - b.nextEligibleAt);
  for (const rule of rules) {
    if (!rule.enabled) {
      summary.skipped.push({ id: rule.id, reason: 'paused' });
      continue;
    }
    if (!opts.force && rule.nextEligibleAt > now) {
      summary.skipped.push({ id: rule.id, reason: 'not_due' });
      continue;
    }
    const last = deps.lastOriginRead.get(rule.origin) ?? 0;
    if (now - last < ORIGIN_GAP_MS) {
      summary.skipped.push({ id: rule.id, reason: 'origin_throttled' });
      continue;
    }
    const snap: Snapshot = (await deps.hasAccess(rule.origin)) ? await deps.read(rule).catch((e) => ({ kind: 'error' as const, message: String(e) })) : { kind: 'no_access' };
    if (snap.kind !== 'not_open' && snap.kind !== 'no_access') deps.lastOriginRead.set(rule.origin, now);
    const ev = evaluate(rule, snap, textHash, rule.ignore);
    const updated: WatchRule = {
      ...rule,
      ...ev.state,
      health: ev.health,
      lastChecked: ev.checked ? new Date(now).toISOString() : rule.lastChecked,
      // Unopened pages are looked for again on the next run; real reads wait a full interval.
      nextEligibleAt: ev.checked ? nextEligible(now, rule.interval, ev.state.failures) : now + 60_000,
    };
    await deps.rules.put(updated);
    summary.checked.push(rule.id);
    if (ev.change) {
      const event = await deps.rules.addEvent(rule.id, { ...ev.change, suggestion: suggestStatus(ev.change.after) });
      summary.events.push(event);
      if (rule.notify) await deps.notify(updated, event).catch(() => undefined);
    }
  }
  return summary;
}

// ---------- Chrome implementations ----------

function samePage(tabUrl: string | undefined, ruleUrl: string): boolean {
  if (!tabUrl) return false;
  try {
    const a = new URL(tabUrl);
    const b = new URL(ruleUrl);
    return a.origin === b.origin && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '');
  } catch {
    return false;
  }
}

export async function readFromOpenTab(rule: WatchRule): Promise<Snapshot> {
  // With the site permission, Chrome reports the address of that site's tabs (no "tabs" permission needed).
  const tabs = await browser.tabs.query({ url: `${rule.origin}/*` });
  const tab = tabs.find((t) => t.id !== undefined && !t.discarded && t.status === 'complete' && samePage(t.url, rule.url));
  if (!tab?.id) return { kind: 'not_open' };
  const [res] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: snapshotInPage, args: [rule.selector] });
  return (res?.result as Snapshot | undefined) ?? { kind: 'error', message: 'No answer' };
}

export async function hasSiteAccess(origin: string): Promise<boolean> {
  try {
    return await browser.permissions.contains({ origins: [`${origin}/*`] });
  } catch {
    return false;
  }
}

export async function notifyChange(rule: WatchRule, _event: WatchEvent): Promise<void> {
  if (!(await browser.permissions.contains({ permissions: ['notifications'] }))) return;
  // The notification names the rule only; the new text stays inside ARGES.
  await browser.notifications.create(`arges-watch-${rule.id}-${Date.now()}`, {
    type: 'basic',
    iconUrl: browser.runtime.getURL('/icon/128.png'),
    title: 'ARGES: a watched status changed',
    message: `${rule.label} changed. Open PortalWatch to review it.`,
    priority: 1,
  });
}

/** Shows the number of unreviewed changes on the toolbar button. */
export async function updateBadge(rules: WatchRules): Promise<void> {
  const n = await rules.unacknowledgedCount();
  await browser.action.setBadgeBackgroundColor({ color: '#B42318' });
  await browser.action.setBadgeText({ text: n ? String(Math.min(n, 99)) : '' });
}

const originReads = new Map<string, number>();
export function chromeWatchDeps(rules: WatchRules): WatchDeps {
  return { rules, now: Date.now, hasAccess: hasSiteAccess, read: readFromOpenTab, notify: notifyChange, lastOriginRead: originReads };
}
