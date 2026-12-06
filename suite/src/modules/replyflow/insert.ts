/**
 * Insert a reviewed draft into an open compose box (spec §4.9).
 *
 * Supported: Gmail (mail.google.com) and WhatsApp Web (web.whatsapp.com).
 * The text goes in as plain text through the browser's own editing command
 * (or as text nodes if that is refused), never as HTML. Nothing is sent:
 * ARGES never presses Enter, clicks Send or submits anything. Any other page,
 * or a page with no compose box open, gets an error and the side panel
 * offers Copy instead.
 *
 * Access to the tab comes from activeTab (the user clicked the ARGES button
 * on it) or a site the user allowed, exactly like Fill.
 */
import { browser } from 'wxt/browser';
import { activeTarget, PageError } from '../fill/page';

export type InsertCode = 'UNSUPPORTED_SITE' | 'NO_COMPOSE' | 'NOT_INSERTED';
export type InsertResult =
  | { ok: true; adapter: 'gmail' | 'whatsapp'; subject: 'set' | 'kept' | 'none' }
  | { ok: false; code: InsertCode; message: string };

/**
 * Runs inside the page (isolated world) via scripting.executeScript, so it
 * must be self-contained: no imports, no closures over module scope.
 */
export function insertDraftInPage(subject: string, body: string, allowFixtures: boolean): InsertResult {
  const host = location.hostname;
  const path = location.pathname;
  let adapter: 'gmail' | 'whatsapp' | null = null;
  if (location.protocol === 'https:' && host === 'mail.google.com') adapter = 'gmail';
  else if (location.protocol === 'https:' && host === 'web.whatsapp.com') adapter = 'whatsapp';
  else if (allowFixtures && host === '127.0.0.1') adapter = path.startsWith('/compose/gmail') ? 'gmail' : path.startsWith('/compose/whatsapp') ? 'whatsapp' : null;
  if (!adapter) return { ok: false, code: 'UNSUPPORTED_SITE', message: 'ARGES can insert drafts in Gmail and WhatsApp Web. Use Copy on other sites.' };

  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };

  let box: HTMLElement | null = null;
  if (adapter === 'gmail') {
    const all = Array.from(document.querySelectorAll<HTMLElement>('div[contenteditable="true"][aria-label="Message Body"], div[contenteditable="true"][g_editable="true"]')).filter(visible);
    box = all[all.length - 1] ?? null;
    if (!box) return { ok: false, code: 'NO_COMPOSE', message: 'Open a new message or a reply in Gmail first, then insert.' };
  } else {
    const all = Array.from(document.querySelectorAll<HTMLElement>('footer div[contenteditable="true"]')).filter(visible);
    box = all[all.length - 1] ?? null;
    if (!box) return { ok: false, code: 'NO_COMPOSE', message: 'Open a chat in WhatsApp Web first, then insert.' };
  }

  // Subject (Gmail only): fill it only when the box is visible and empty, so a reply's "Re: …" is kept.
  let subjectState: 'set' | 'kept' | 'none' = 'none';
  if (adapter === 'gmail' && subject) {
    const scope = box.closest('form') ?? box.closest('[role="dialog"]') ?? box.closest('table') ?? document;
    const input = Array.from(scope.querySelectorAll<HTMLInputElement>('input[name="subjectbox"]')).find(visible);
    if (input) {
      if (input.value.trim()) subjectState = 'kept';
      else {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, subject);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        subjectState = 'set';
      }
    }
  }

  // Body: insert at the start, before any signature or quoted text already there.
  box.focus();
  const sel = window.getSelection();
  if (sel) {
    const range = document.createRange();
    range.setStart(box, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  const before = box.innerText;
  let done = false;
  try {
    done = document.execCommand('insertText', false, body);
  } catch {
    done = false;
  }
  if (!done || box.innerText === before) {
    const frag = document.createDocumentFragment();
    body.split('\n').forEach((line, i) => {
      if (i) frag.appendChild(document.createElement('br'));
      frag.appendChild(document.createTextNode(line));
    });
    box.insertBefore(frag, box.firstChild);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: body }));
  }
  const probe = body.split('\n').find((l) => l.trim())?.trim().slice(0, 30) ?? '';
  if (probe && !box.innerText.includes(probe)) return { ok: false, code: 'NOT_INSERTED', message: 'The compose box did not accept the text. Use Copy and paste it instead.' };
  return { ok: true, adapter, subject: subjectState };
}

/** Inserts into the active tab. Throws PageError when ARGES cannot reach the tab. */
export async function insertDraft(subject: string, body: string): Promise<InsertResult> {
  const t = await activeTarget();
  try {
    const [res] = await browser.scripting.executeScript({
      target: { tabId: t.tabId },
      func: insertDraftInPage,
      args: [subject, body, import.meta.env.MODE === 'e2e'],
    });
    const out = res?.result as InsertResult | undefined;
    if (!out) throw new PageError('FAILED', 'The page did not answer.');
    return out;
  } catch (e) {
    if (e instanceof PageError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    if (/cannot access|permission|host/i.test(msg)) {
      throw new PageError('NO_ACCESS', 'ARGES has no access to this tab yet. Click the ARGES toolbar button while it is open and choose Open sidebar, or use Copy.');
    }
    if (/chrome:\/\/|cannot be scripted|extensions gallery/i.test(msg)) throw new PageError('UNSUPPORTED_PAGE', 'Chrome does not let extensions work on this page. Use Copy.');
    throw new PageError('FAILED', 'ARGES could not reach this tab. Use Copy.');
  }
}
