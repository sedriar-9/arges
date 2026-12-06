/**
 * Standalone mode (spec §4.1): read the email that is open in a Gmail tab,
 * only when the employee clicks "Save email" in the side panel. Nothing is
 * read in the background, and no password, cookie or session token is
 * touched. The page function returns what is visible in the open
 * conversation; the side panel shows it and the employee ticks which
 * messages to save and whether to keep their text.
 *
 * Gmail's page structure is not a public API. If it changes, reading fails
 * with a clear message and the employee can add the email by hand on the
 * Relay page.
 */
import { browser } from 'wxt/browser';
import { z } from 'zod';
import { activeTarget, PageError } from '../fill/page';

export interface PageMessage {
  messageId: string;
  threadId: string;
  fromName: string;
  fromEmail: string;
  toEmails: string[];
  date: string;
  body: string;
}
export type PageRead =
  | { ok: true; accountEmail: string; subject: string; messages: PageMessage[] }
  | { ok: false; code: 'UNSUPPORTED_SITE' | 'NO_ACCOUNT' | 'NO_MESSAGE'; message: string };

/**
 * Runs inside the page (isolated world) via scripting.executeScript, so it
 * must be self-contained: no imports, no closures over module scope.
 */
export function readGmailInPage(allowFixtures: boolean): PageRead {
  const host = location.hostname;
  const ok = (location.protocol === 'https:' && host === 'mail.google.com') || (allowFixtures && host === '127.0.0.1' && location.pathname.startsWith('/mail/gmail'));
  if (!ok) return { ok: false, code: 'UNSUPPORTED_SITE', message: 'Open the email in Gmail (mail.google.com), then click Save email.' };

  const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  // The signed-in account: the page title ("Subject - me@example.com - Gmail") or the account button.
  let account = '';
  const t = document.title.match(emailRe);
  if (t) account = t[0];
  if (!account) {
    const btn = document.querySelector('a[aria-label*="Google Account"], [data-account-email]');
    const m = (btn?.getAttribute('data-account-email') || btn?.getAttribute('aria-label') || '').match(emailRe);
    if (m) account = m[0];
  }
  if (!account) return { ok: false, code: 'NO_ACCOUNT', message: 'ARGES could not tell which Gmail account this is. Add the email by hand on the Relay page.' };

  const subject = (document.querySelector('h2.hP, h2[data-thread-perm-id]')?.textContent || '').trim();
  const threadId = document.querySelector('h2[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || '';
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-legacy-message-id]'));
  const messages: PageMessage[] = [];
  for (const n of nodes) {
    const id = n.getAttribute('data-legacy-message-id') || '';
    if (!/^[0-9a-f]{6,32}$/i.test(id)) continue;
    const from = n.querySelector('span.gD[email], span[email][name]');
    const body = n.querySelector<HTMLElement>('div.a3s');
    // Collapsed messages in a thread have no body on screen; only read the open ones.
    if (!body) continue;
    const to = Array.from(n.querySelectorAll('span.g2[email]')).map((e) => e.getAttribute('email') || '').filter(Boolean);
    const dateEl = n.querySelector('span.g3[title], span[data-arges-date]');
    messages.push({
      messageId: id,
      threadId,
      fromName: from?.getAttribute('name') || from?.textContent?.trim() || '',
      fromEmail: from?.getAttribute('email') || '',
      toEmails: to,
      date: dateEl?.getAttribute('data-arges-date') || dateEl?.getAttribute('title') || '',
      body: (body.innerText || '').slice(0, 100_000),
    });
  }
  if (!messages.length) return { ok: false, code: 'NO_MESSAGE', message: 'Open one email (not the inbox list) and expand the message you want, then click Save email.' };
  return { ok: true, accountEmail: account, subject, messages };
}

const MessageSchema = z.object({
  messageId: z.string().regex(/^[0-9a-f]{6,32}$/i),
  threadId: z.string().max(64),
  fromName: z.string().max(300),
  fromEmail: z.string().max(320),
  toEmails: z.array(z.string().max(320)).max(100),
  date: z.string().max(100),
  body: z.string().max(100_000),
});
const ReadSchema = z.union([
  z.object({ ok: z.literal(true), accountEmail: z.string().email().max(320), subject: z.string().max(1000), messages: z.array(MessageSchema).min(1).max(100) }),
  z.object({ ok: z.literal(false), code: z.enum(['UNSUPPORTED_SITE', 'NO_ACCOUNT', 'NO_MESSAGE']), message: z.string().max(500) }),
]);

/** Parses a Gmail date tooltip ("Mon, 1 Dec 2026, 10:15") or ISO string; empty when unknown. */
export function parseMailDate(s: string): string {
  if (!s) return '';
  const d = new Date(s.replace(/,(?=\s*\d{1,2}:\d{2})/, ''));
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/** Reads the open conversation in the active tab. Throws PageError when ARGES cannot reach the tab. */
export async function readOpenEmail(): Promise<PageRead> {
  const t = await activeTarget();
  let raw: unknown;
  try {
    const [res] = await browser.scripting.executeScript({ target: { tabId: t.tabId }, func: readGmailInPage, args: [import.meta.env.MODE === 'e2e'] });
    raw = res?.result;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/cannot access|permission|host/i.test(msg)) {
      throw new PageError('NO_ACCESS', 'ARGES has no access to this tab yet. Click the ARGES toolbar button while Gmail is open and choose Open sidebar.');
    }
    throw new PageError('FAILED', 'ARGES could not reach this tab.');
  }
  const parsed = ReadSchema.safeParse(raw);
  if (!parsed.success) throw new PageError('FAILED', 'The page answered with something ARGES did not expect. Add the email by hand on the Relay page.');
  return parsed.data;
}

/**
 * The link that opens a message in Gmail. It names the account by address
 * (`authuser`), never by position (`/u/0/`), so a link saved for account A
 * opens account A or asks to sign in to it; it never silently opens whichever
 * account happens to be first in this browser.
 */
export function gmailLink(accountEmail: string, messageId: string): string {
  if (!/^[0-9a-f]{6,32}$/i.test(messageId)) return '';
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(accountEmail.trim().toLowerCase())}#all/${messageId.toLowerCase()}`;
}
