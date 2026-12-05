/**
 * Side panel <-> page bridge. The scanner is injected into one tab only when
 * the user presses Scan, using either the temporary access Chrome gives after
 * the ARGES toolbar button or shortcut is used on that tab (activeTab), or a
 * site the user allowed permanently. Each injection gets a fresh nonce.
 */
import { browser } from 'wxt/browser';
import { toBase64, randomBytes } from '../../lib/encoding';
import type { FillInstruction, FillOutcome, PageRequest, PageResponse, ScanResult } from './types';

export interface PageTarget {
  tabId: number;
  /** Known only when ARGES has access to the tab. */
  url?: string;
  origin?: string;
}

export class PageError extends Error {
  constructor(
    public code: 'NO_TAB' | 'NO_ACCESS' | 'UNSUPPORTED_PAGE' | 'STALE' | 'FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'PageError';
  }
}

/** Test builds may point the panel at a specific tab with ?tabId=. Release builds ignore it. */
function forcedTabId(): number | null {
  if (import.meta.env.MODE !== 'e2e' || typeof location === 'undefined') return null;
  const v = new URLSearchParams(location.search).get('tabId');
  return v ? Number(v) : null;
}

export function originOfUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

export async function activeTarget(): Promise<PageTarget> {
  const forced = forcedTabId();
  const tab = forced !== null ? await browser.tabs.get(forced) : (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab?.id) throw new PageError('NO_TAB', 'No page is open in this window.');
  return { tabId: tab.id, url: tab.url, origin: originOfUrl(tab.url) };
}

export function originPattern(origin: string): string {
  return `${origin}/*`;
}

export async function hasSiteAccess(origin: string): Promise<boolean> {
  try {
    return await browser.permissions.contains({ origins: [originPattern(origin)] });
  } catch {
    return false;
  }
}

/** Must be called from a click handler (Chrome requires a user gesture). */
export async function requestSiteAccess(origin: string): Promise<boolean> {
  return browser.permissions.request({ origins: [originPattern(origin)] });
}

export async function removeSiteAccess(origin: string): Promise<boolean> {
  return browser.permissions.remove({ origins: [originPattern(origin)] });
}

/** Sites the user allowed permanently (optional host permissions). */
export async function allowedSites(): Promise<string[]> {
  const all = await browser.permissions.getAll();
  return (all.origins ?? []).map((o) => o.replace(/\/\*$/, '')).filter((o) => /^https?:\/\//.test(o));
}

function friendly(e: unknown): PageError {
  const msg = e instanceof Error ? e.message : String(e);
  if (/cannot access|permission|host/i.test(msg)) {
    return new PageError('NO_ACCESS', 'ARGES has no access to this page yet. Click the ARGES toolbar button while this page is open, then choose Open sidebar, or allow the site permanently.');
  }
  if (/chrome:\/\/|extensions gallery|webstore|cannot be scripted/i.test(msg)) {
    return new PageError('UNSUPPORTED_PAGE', 'Chrome does not let extensions work on this page.');
  }
  if (/receiving end does not exist|message port closed/i.test(msg)) {
    return new PageError('STALE', 'The page reloaded. Scan it again.');
  }
  return new PageError('FAILED', 'ARGES could not reach this page.');
}

export class PageSession {
  private nonce = '';
  constructor(public readonly tabId: number) {}

  private async inject(): Promise<void> {
    this.nonce = toBase64(randomBytes(18));
    try {
      await browser.scripting.executeScript({ target: { tabId: this.tabId }, files: ['/content-scripts/fill.js'] });
      await browser.scripting.executeScript({
        target: { tabId: this.tabId },
        func: (n: string) => (globalThis as unknown as { __argesFill?: { arm(n: string): void } }).__argesFill?.arm(n),
        args: [this.nonce],
      });
    } catch (e) {
      throw friendly(e);
    }
  }

  private async send(req: PageRequest): Promise<PageResponse> {
    let res: PageResponse | undefined;
    try {
      res = (await browser.tabs.sendMessage(this.tabId, req, { frameId: 0 })) as PageResponse | undefined;
    } catch (e) {
      throw friendly(e);
    }
    if (!res) throw new PageError('FAILED', 'The page did not answer.');
    if (!res.ok) throw new PageError(res.code === 'STALE' ? 'STALE' : 'FAILED', res.message);
    return res;
  }

  async scan(): Promise<ScanResult> {
    await this.inject();
    const res = await this.send({ kind: 'arges.scan', nonce: this.nonce });
    if (!('scan' in res)) throw new PageError('FAILED', 'Unexpected answer from the page.');
    return res.scan;
  }

  async fill(scan: ScanResult, fills: FillInstruction[]): Promise<FillOutcome[]> {
    const res = await this.send({ kind: 'arges.fill', nonce: this.nonce, scanId: scan.scanId, url: scan.url, fills });
    if (!('outcomes' in res)) throw new PageError('FAILED', 'Unexpected answer from the page.');
    return res.outcomes;
  }

  async read(scan: ScanResult, fids: string[]): Promise<Record<string, string>> {
    const res = await this.send({ kind: 'arges.read', nonce: this.nonce, scanId: scan.scanId, url: scan.url, fids });
    if (!('values' in res)) throw new PageError('FAILED', 'Unexpected answer from the page.');
    return res.values;
  }
}
