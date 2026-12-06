/**
 * ProcessBook recorder, injected into one tab only after the user presses
 * Record in the side panel (scripting API, never declared in the manifest).
 * It reports clicks and which fields changed, never typed values, and nothing
 * for password, one-time-code, card or hidden fields. It talks only over a
 * port whose name carries the nonce the side panel set for this injection,
 * stops reporting while paused, and removes its listeners when stopped.
 */
import { describeChange, describeClick, sensitiveRects } from '../src/modules/processbook/describe';

interface RecBridge {
  arm(nonce: string): void;
}

declare global {
  // eslint-disable-next-line no-var
  var __argesRec: RecBridge | undefined;
}

export default defineContentScript({
  registration: 'runtime',
  matches: [],
  main() {
    if (globalThis.__argesRec) return;
    let port: Browser.runtime.Port | null = null;
    let paused = false;

    const send = (msg: unknown) => {
      try {
        port?.postMessage(msg);
      } catch {
        port = null;
      }
    };
    const onClick = (e: MouseEvent) => {
      if (!port || paused || !e.isTrusted || !(e.target instanceof Element)) return;
      const a = describeClick(e.target);
      if (a) send({ type: 'step', action: a });
    };
    const onChange = (e: Event) => {
      if (!port || paused || !e.isTrusted || !(e.target instanceof Element)) return;
      const a = describeChange(e.target);
      if (a) send({ type: 'step', action: a });
    };
    const detach = () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('change', onChange, true);
      port = null;
    };

    globalThis.__argesRec = {
      arm(nonce: string) {
        if (typeof nonce !== 'string' || nonce.length < 16) return;
        try {
          port?.disconnect();
        } catch {
          /* already closed */
        }
        port = browser.runtime.connect({ name: `arges-rec:${nonce}` });
        paused = false;
        document.addEventListener('click', onClick, true);
        document.addEventListener('change', onChange, true);
        port.onDisconnect.addListener(detach);
        port.onMessage.addListener((m: { type?: string }) => {
          if (m?.type === 'pause') paused = true;
          else if (m?.type === 'resume') paused = false;
          else if (m?.type === 'stop') {
            const p = port;
            detach();
            p?.disconnect();
          } else if (m?.type === 'rects') send({ type: 'rects', rects: sensitiveRects(document), vw: window.innerWidth, vh: window.innerHeight });
        });
      },
    };
  },
});
