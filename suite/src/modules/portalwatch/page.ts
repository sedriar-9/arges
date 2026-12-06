/**
 * Functions that run inside a portal page through scripting.executeScript.
 * Each must be self-contained (no imports, no outer variables). They read
 * visible text only, never form values, and never click, submit or reload.
 */

export type PickResult =
  | { ok: true; selector: string; text: string; title: string }
  | { ok: false; reason: 'cancelled' | 'form_field' | 'timeout' };

/** Lets the user click the area to watch. Esc cancels. Resolves after one click or 90 s. */
export function pickAreaInPage(): Promise<PickResult> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.setAttribute('data-arges-picker', '');
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;pointer-events:none;border:2px solid #2457E6;background:rgba(36,87,230,.12);border-radius:4px;z-index:2147483647;transition:all .05s';
    const tip = document.createElement('div');
    tip.textContent = 'ARGES: click the status text to watch · Esc to cancel';
    tip.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);background:#152238;color:#fff;font:13px system-ui;padding:6px 10px;border-radius:6px;z-index:2147483647;pointer-events:none';
    root.append(box, tip);
    document.documentElement.appendChild(host);

    const isField = (el: Element) => !!el.closest('input,textarea,select,[contenteditable="true"],[contenteditable=""]') || !!el.querySelector('input[type="password"]');
    let current: Element | null = null;
    const move = (e: MouseEvent) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || host.contains(el)) return;
      current = el;
      const r = el.getBoundingClientRect();
      Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    const cssPath = (el: Element): string => {
      const parts: string[] = [];
      let node: Element | null = el;
      while (node && node !== document.documentElement && parts.length < 8) {
        if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
          parts.unshift(`#${CSS.escape(node.id)}`);
          break;
        }
        const tag = node.tagName.toLowerCase();
        const parent: Element | null = node.parentElement;
        if (!parent) {
          parts.unshift(tag);
          break;
        }
        const same = Array.from(parent.children).filter((c) => c.tagName === node!.tagName);
        parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
        node = parent;
      }
      return parts.join(' > ');
    };
    const done = (r: PickResult) => {
      clearTimeout(timer);
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      host.remove();
      resolve(r);
    };
    const click = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const el = current ?? (e.target as Element);
      if (!el || isField(el)) return done({ ok: false, reason: 'form_field' });
      done({ ok: true, selector: cssPath(el), text: ((el as HTMLElement).innerText ?? el.textContent ?? '').slice(0, 5000), title: document.title.slice(0, 200) });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        done({ ok: false, reason: 'cancelled' });
      }
    };
    const timer = setTimeout(() => done({ ok: false, reason: 'timeout' }), 90_000);
    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
  });
}

export type PageSnapshot = { kind: 'ok'; text: string } | { kind: 'selector_missing'; login: boolean };

/** Reads the visible text of the watched area. */
export function snapshotInPage(selector: string): PageSnapshot {
  let el: Element | null = null;
  try {
    el = document.querySelector(selector);
  } catch {
    el = null;
  }
  const visible = (e: Element) => {
    const r = (e as HTMLElement).getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  if (!el || !visible(el)) {
    const login = Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
    return { kind: 'selector_missing', login };
  }
  return { kind: 'ok', text: ((el as HTMLElement).innerText ?? el.textContent ?? '').slice(0, 10_000) };
}
