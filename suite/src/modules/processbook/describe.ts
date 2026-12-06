/**
 * Turns a click or a field change into a generic, value-free step for
 * ProcessBook (spec §4.6). Runs in the recorded page (bundled into the
 * recorder content script). It never reads what was typed or chosen, and
 * it returns nothing at all for password, one-time-code, card and hidden
 * fields.
 */

export interface RecordedAction {
  kind: 'click' | 'input' | 'choose';
  title: string;
  selectorHint: string;
}

const SECRET_NAME = /pass|pwd|otp|one.?time|totp|2fa|mfa|pin\b|cvv|cvc|card.?(num|no)|cc.?num|security.?code|secret|token/i;

/** True for fields whose very existence in a step could leak something, or that must never be described. */
export function isSecretField(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const input = el.closest('input, textarea, select') as HTMLInputElement | null;
  if (!input) return false;
  const type = (input.getAttribute('type') ?? '').toLowerCase();
  if (type === 'password' || type === 'hidden') return true;
  const ac = (input.getAttribute('autocomplete') ?? '').toLowerCase();
  if (/one-time-code|cc-|current-password|new-password/.test(ac)) return true;
  const idish = `${input.name} ${input.id} ${input.getAttribute('aria-label') ?? ''} ${input.getAttribute('placeholder') ?? ''}`;
  return SECRET_NAME.test(idish);
}

function clean(s: string | null | undefined, max = 60): string {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function labelFor(el: HTMLElement): string {
  const aria = el.getAttribute('aria-label');
  if (aria) return clean(aria);
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    const t = by
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ');
    if (clean(t)) return clean(t);
  }
  if (el.id) {
    const l = el.ownerDocument.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (l && clean(l.textContent)) return clean(l.textContent);
  }
  const wrap = el.closest('label');
  if (wrap) {
    // Label text without the field's own text.
    const copy = wrap.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('input,select,textarea').forEach((n) => n.remove());
    if (clean(copy.textContent)) return clean(copy.textContent);
  }
  return clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) || clean(el.getAttribute('name')) || '';
}

function hint(el: HTMLElement, name: string): string {
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute('role');
  return clean(`${role ?? tag}${name ? ` "${name}"` : ''}`, 120);
}

/** For a click: the nearest actionable element, labelled by its visible name. Text fields are described on change instead. */
export function describeClick(target: Element): RecordedAction | null {
  if (isSecretField(target)) return null;
  const el = target.closest<HTMLElement>('a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], input[type="submit"], input[type="button"], input[type="checkbox"], input[type="radio"], summary');
  if (!el) return null;
  const isInput = el instanceof HTMLInputElement;
  const name = isInput && (el.type === 'submit' || el.type === 'button') ? clean(el.value) || labelFor(el) : isInput ? labelFor(el) : labelFor(el) || clean(el.innerText || el.textContent);
  if (isInput && (el.type === 'checkbox' || el.type === 'radio')) {
    return { kind: 'click', title: el.type === 'checkbox' ? `Tick “${name || 'the box'}”` : `Choose “${name || 'the option'}”`, selectorHint: hint(el, name) };
  }
  const what = el.tagName === 'A' || el.getAttribute('role') === 'link' ? 'link' : el.getAttribute('role') === 'tab' ? 'tab' : 'button';
  return { kind: 'click', title: name ? `Click the “${name}” ${what}` : `Click the ${what}`, selectorHint: hint(el, name) };
}

/** For a change event on a field: says which field, never what was entered. */
export function describeChange(target: Element): RecordedAction | null {
  if (isSecretField(target)) return null;
  const el = target as HTMLElement;
  if (el instanceof HTMLSelectElement) {
    const name = labelFor(el);
    return { kind: 'choose', title: `Choose an option in “${name || 'the list'}”`, selectorHint: hint(el, name) };
  }
  if (el instanceof HTMLInputElement && ['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file', 'range', 'color'].includes(el.type)) return null;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable) {
    const name = labelFor(el);
    return { kind: 'input', title: `Fill in “${name || 'the field'}”`, selectorHint: hint(el, name) };
  }
  return null;
}

/** Rectangles (CSS px, viewport) of every field that may show typed data, for default screenshot redaction. */
export function sensitiveRects(doc: Document): { x: number; y: number; w: number; h: number }[] {
  const out: { x: number; y: number; w: number; h: number }[] = [];
  doc.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable="true"], [contenteditable=""]').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0) out.push({ x: Math.max(0, r.left - 2), y: Math.max(0, r.top - 2), w: r.width + 4, h: r.height + 4 });
  });
  return out.slice(0, 200);
}
