/**
 * Form scanner, injected into one tab only when the user asks (scripting API,
 * never declared in the manifest). It answers only messages from this
 * extension that carry the nonce the side panel set when it injected the
 * script, and it never submits a form or clicks anything.
 */
import { applyFill, readValues, scanDocument, type ScanState } from '../src/modules/fill/dom';
import type { PageRequest, PageResponse } from '../src/modules/fill/types';

interface Bridge {
  nonces: Set<string>;
  state: ScanState | null;
  arm(nonce: string): void;
}

declare global {
  // eslint-disable-next-line no-var
  var __argesFill: Bridge | undefined;
}

export default defineContentScript({
  registration: 'runtime',
  matches: [],
  main() {
    if (globalThis.__argesFill) return;
    const bridge: Bridge = {
      nonces: new Set(),
      state: null,
      arm(nonce: string) {
        if (typeof nonce === 'string' && nonce.length >= 16) this.nonces.add(nonce);
      },
    };
    globalThis.__argesFill = bridge;

    browser.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id || sender.tab) return; // only this extension's own pages
      const req = raw as PageRequest;
      if (!req || typeof req !== 'object' || typeof req.kind !== 'string' || !req.kind.startsWith('arges.')) return;
      const reply = (r: PageResponse) => sendResponse(r);
      if (!bridge.nonces.has(req.nonce)) {
        reply({ ok: false, code: 'BAD_REQUEST', message: 'Unknown request.' });
        return;
      }
      if (req.kind === 'arges.scan') {
        const scanId = crypto.randomUUID();
        const { result, state } = scanDocument(document, scanId);
        bridge.state = state;
        reply({ ok: true, scan: result });
        return;
      }
      const state = bridge.state;
      if (!state || state.scanId !== req.scanId) {
        reply({ ok: false, code: 'STALE', message: 'The page was scanned again or reloaded. Scan it again.' });
        return;
      }
      if (req.kind === 'arges.fill') {
        if (!Array.isArray(req.fills) || req.fills.some((f) => typeof f?.fid !== 'string' || typeof f?.value !== 'string')) {
          reply({ ok: false, code: 'BAD_REQUEST', message: 'Malformed fill.' });
          return;
        }
        const out = applyFill(state, location.href, req.fills);
        reply(out === 'STALE' ? { ok: false, code: 'STALE', message: 'The page changed since it was scanned. Scan it again.' } : { ok: true, outcomes: out });
        return;
      }
      if (req.kind === 'arges.read') {
        const out = readValues(state, location.href, Array.isArray(req.fids) ? req.fids.filter((f) => typeof f === 'string') : []);
        reply(out === 'STALE' ? { ok: false, code: 'STALE', message: 'The page changed since it was scanned. Scan it again.' } : { ok: true, values: out });
        return;
      }
      reply({ ok: false, code: 'BAD_REQUEST', message: 'Unknown request.' });
    });
  },
});
