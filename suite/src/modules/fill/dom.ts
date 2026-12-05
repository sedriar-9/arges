/**
 * In-page form scanning and filling. Runs inside the web page (injected only
 * after the user allows the site). It reads labels and structure, never typed
 * values, and it never submits, clicks buttons or touches excluded fields.
 */
import type { FillInstruction, FillOutcome, ScanResult, ScannedField, SkippedField, FieldKind } from './types';

const OTP = /\b(otp|one[\s_-]?time|verification[\s_-]?code|2fa|mfa|totp|sms[\s_-]?code|security[\s_-]?code|pin)\b/i;
const CAPTCHA = /captcha|recaptcha|hcaptcha|turnstile|i'?m not a robot/i;
const PAYMENT = /\b(card[\s_-]?(number|no)|cc[\s_-]?(num|number)|cvv|cvc|csc|expiry[\s_-]?(month|year)|iban|swift|bic|sort[\s_-]?code|account[\s_-]?number|routing)\b/i;
const TEXTISH = new Set(['', 'text', 'email', 'tel', 'date', 'number', 'url', 'search']);

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

function cssEscape(s: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

export function labelFor(el: HTMLElement, doc: Document): string {
  const aria = clean(el.getAttribute('aria-label'));
  if (aria) return aria;
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby) {
    const text = clean(labelledby.split(/\s+/).map((id) => doc.getElementById(id)?.textContent ?? '').join(' '));
    if (text) return text;
  }
  if (el.id) {
    const l = doc.querySelector(`label[for="${cssEscape(el.id)}"]`);
    if (l) return clean(l.textContent);
  }
  const wrap = el.closest('label');
  if (wrap) {
    const copy = wrap.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('input,select,textarea,option').forEach((n) => n.remove());
    const t = clean(copy.textContent);
    if (t) return t;
  }
  return clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) || clean(el.getAttribute('name')) || clean(el.id);
}

/** A selector that should survive re-renders: unique id, else unique name, else a structural path. */
export function stableSelector(el: Element, doc: Document): string {
  const tag = el.tagName.toLowerCase();
  if (el.id && !/\d{4,}|[:]|^ember|^react|^mui-|^radix-/i.test(el.id) && doc.querySelectorAll(`#${cssEscape(el.id)}`).length === 1) return `#${cssEscape(el.id)}`;
  const name = el.getAttribute('name');
  if (name) {
    const sel = `${tag}[name="${name.replace(/"/g, '\\"')}"]`;
    if (doc.querySelectorAll(sel).length === 1) return sel;
  }
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== doc.body && parts.length < 6) {
    const parent: Element | null = node.parentElement;
    const t = node.tagName.toLowerCase();
    if (!parent) break;
    const same = Array.from(parent.children).filter((c) => c.tagName === node!.tagName);
    parts.unshift(same.length > 1 ? `${t}:nth-of-type(${same.indexOf(node) + 1})` : t);
    node = parent;
  }
  return parts.join(' > ');
}

function isVisible(el: HTMLElement): boolean {
  if (el.closest('[hidden],[aria-hidden="true"]')) return false;
  const win = el.ownerDocument.defaultView;
  if (win) {
    let n: HTMLElement | null = el;
    while (n) {
      const st = win.getComputedStyle(n);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      n = n.parentElement;
    }
  }
  // Layout-less environments (tests) report 0 sizes; only trust sizes when layout exists.
  const rect = el.getBoundingClientRect();
  const hasLayout = el.ownerDocument.body.getBoundingClientRect().width > 0;
  return !hasLayout || rect.width > 0 || rect.height > 0;
}

function exclusion(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, label: string): SkippedField['reason'] | null {
  const type = el instanceof HTMLInputElement ? (el.getAttribute('type') ?? '').toLowerCase() : '';
  if (type === 'password') return 'password';
  if (type === 'hidden') return 'hidden';
  if (type === 'file') return 'file';
  const ac = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  const hay = `${label} ${el.getAttribute('name') ?? ''} ${el.id} ${el.getAttribute('placeholder') ?? ''} ${el.className}`;
  if (ac.includes('one-time-code') || OTP.test(hay)) return 'otp';
  if (CAPTCHA.test(hay) || el.closest('.g-recaptcha,.h-captcha,.cf-turnstile,[data-sitekey]')) return 'captcha';
  if (/^cc-/.test(ac) || PAYMENT.test(hay)) return 'payment';
  if (el instanceof HTMLInputElement && !TEXTISH.has(type)) return 'unsupported';
  if (el.disabled || (el as HTMLInputElement).readOnly) return 'disabled';
  return null;
}

export interface ScanState {
  scanId: string;
  url: string;
  elements: Map<string, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>;
}

export function scanDocument(doc: Document, scanId: string): { result: ScanResult; state: ScanState } {
  const elements = new Map<string, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
  const fields: ScannedField[] = [];
  const skipped: SkippedField[] = [];
  const all = Array.from(doc.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'));
  let n = 0;
  for (const el of all) {
    const type = el instanceof HTMLInputElement ? (el.getAttribute('type') ?? '').toLowerCase() : '';
    if (['submit', 'button', 'reset', 'image'].includes(type)) continue;
    if (type === 'hidden') {
      skipped.push({ label: clean(el.getAttribute('name')) || 'hidden field', reason: 'hidden' });
      continue;
    }
    const label = labelFor(el, doc);
    const why = exclusion(el, label);
    if (why) {
      skipped.push({ label: label || why, reason: why });
      continue;
    }
    if (!isVisible(el)) {
      skipped.push({ label: label || 'hidden field', reason: 'hidden' });
      continue;
    }
    const fid = `f${++n}`;
    elements.set(fid, el);
    const kind: FieldKind = el instanceof HTMLSelectElement ? 'select' : el instanceof HTMLTextAreaElement ? 'textarea' : ((type || 'text') === 'search' ? 'text' : ((type || 'text') as FieldKind));
    const f: ScannedField = {
      fid,
      kind,
      label,
      name: el.getAttribute('name') ?? '',
      id: el.id,
      autocomplete: (el.getAttribute('autocomplete') ?? '').toLowerCase(),
      placeholder: clean(el.getAttribute('placeholder')),
      selector: stableSelector(el, doc),
      required: el.required || el.getAttribute('aria-required') === 'true',
      hasValue: el instanceof HTMLSelectElement ? el.selectedIndex > 0 : el.value.trim() !== '',
    };
    if (el instanceof HTMLSelectElement) f.options = Array.from(el.options).map((o) => ({ value: o.value, text: clean(o.textContent) }));
    fields.push(f);
  }
  const url = doc.location?.href ?? '';
  const loc = safeUrl(url);
  return {
    result: { scanId, url, origin: loc?.origin ?? '', path: loc?.pathname ?? '', title: clean(doc.title), fields, skipped, frames: doc.querySelectorAll('iframe, frame').length },
    state: { scanId, url, elements },
  };
}

function safeUrl(u: string): URL | null {
  try {
    return new URL(u);
  } catch {
    return null;
  }
}

/** Sets a value the way a user would, so frameworks (React, Angular, Vue) notice it. */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  el.focus?.();
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.blur?.();
}

export function applyFill(state: ScanState, currentUrl: string, fills: FillInstruction[]): FillOutcome[] | 'STALE' {
  if (currentUrl !== state.url) return 'STALE';
  return fills.map(({ fid, value }) => {
    const el = state.elements.get(fid);
    if (!el || !el.isConnected) return { fid, status: 'missing', message: 'The field is no longer on the page.' };
    const label = labelFor(el, el.ownerDocument);
    if (exclusion(el, label) || !isVisible(el)) return { fid, status: 'failed', message: 'This field cannot be filled.' };
    try {
      setNativeValue(el, value);
    } catch {
      return { fid, status: 'failed', message: 'The page rejected the value.' };
    }
    const ok = el.value === value;
    return ok ? { fid, status: 'filled' } : { fid, status: 'failed', message: 'The page changed the value after filling. Check it by hand.' };
  });
}

/** Reads current values of specific fields, for DocMatch checks only. */
export function readValues(state: ScanState, currentUrl: string, fids: string[]): Record<string, string> | 'STALE' {
  if (currentUrl !== state.url) return 'STALE';
  const out: Record<string, string> = {};
  for (const fid of fids) {
    const el = state.elements.get(fid);
    if (!el || !el.isConnected) continue;
    out[fid] = el instanceof HTMLSelectElement ? clean(el.selectedOptions[0]?.textContent) || el.value : el.value;
  }
  return out;
}
