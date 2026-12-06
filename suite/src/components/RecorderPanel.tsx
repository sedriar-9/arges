import { Camera, Circle, Pause, Play, Square, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { randomBytes, toBase64 } from '../lib/encoding';
import { cleanLink } from '../modules/deskflow/links';
import { activeTarget, hasSiteAccess, originOfUrl, originPattern, PageError } from '../modules/fill/page';
import type { RecordedAction } from '../modules/processbook/describe';
import { getSops, type SopStep } from '../modules/processbook/sops';
import { errorText } from './FillPanel';
import { RedactionEditor, scaleRects, type Box } from './RedactionEditor';
import { openWorkspace } from './VaultGate';
import { Button, Notice, TextField } from './ui';

interface DraftStep extends Omit<SopStep, 'imageId'> {
  png?: Uint8Array<ArrayBuffer>;
}

function safeUrl(u: string | undefined): string {
  if (!u) return '';
  try {
    return cleanLink(u).url;
  } catch {
    return '';
  }
}

/**
 * Side panel recorder for ProcessBook (spec §4.6). Records clicks, which
 * fields changed (never their values) and page changes on one tab, only
 * between Record and Finish, and not while paused. Screenshots are taken only
 * when asked, and only a redacted copy is kept.
 */
export function RecorderPanel({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [state, setState] = useState<'idle' | 'recording' | 'paused' | 'saved'>('idle');
  const [steps, setSteps] = useState<DraftStep[]>([]);
  const [msg, setMsg] = useState<{ tone: 'success' | 'warning' | 'error' | 'info'; text: string } | null>(null);
  const [shotConsent, setShotConsent] = useState(false);
  const [askConsent, setAskConsent] = useState(false);
  const [capture, setCapture] = useState<{ src: string; rects: Box[]; vw: number; vh: number } | null>(null);
  const tabId = useRef<number | null>(null);
  const port = useRef<Browser.runtime.Port | null>(null);
  const nonce = useRef('');
  const pausedRef = useRef(false);
  const lastUrl = useRef('');
  const rectsWaiter = useRef<((r: { rects: Box[]; vw: number; vh: number }) => void) | null>(null);

  const addStep = (s: Omit<DraftStep, 'id' | 'timestamp' | 'notes' | 'instruction'> & Partial<DraftStep>) =>
    setSteps((cur) => [...cur, { id: crypto.randomUUID(), timestamp: new Date().toISOString(), notes: '', instruction: '', ...s }]);

  async function inject(id: number) {
    nonce.current = toBase64(randomBytes(18));
    await browser.scripting.executeScript({ target: { tabId: id }, files: ['/content-scripts/recorder.js'] });
    await browser.scripting.executeScript({
      target: { tabId: id },
      func: (n: string) => (globalThis as unknown as { __argesRec?: { arm(n: string): void } }).__argesRec?.arm(n),
      args: [nonce.current],
    });
  }

  // Accept only the port opened by the script this panel injected.
  useEffect(() => {
    const onConnect = (p: Browser.runtime.Port) => {
      if (p.name !== `arges-rec:${nonce.current}` || p.sender?.tab?.id !== tabId.current || p.sender?.frameId !== 0) return;
      port.current = p;
      if (pausedRef.current) p.postMessage({ type: 'pause' });
      p.onMessage.addListener((m: { type?: string; action?: RecordedAction; rects?: Box[]; vw?: number; vh?: number }) => {
        if (m?.type === 'step' && m.action && !pausedRef.current) {
          const a = m.action;
          if (!['click', 'input', 'choose'].includes(a.kind) || typeof a.title !== 'string') return;
          addStep({ kind: a.kind, title: a.title.slice(0, 300), selectorHint: String(a.selectorHint ?? '').slice(0, 200), url: lastUrl.current });
        } else if (m?.type === 'rects' && rectsWaiter.current) {
          rectsWaiter.current({ rects: Array.isArray(m.rects) ? m.rects.slice(0, 200) : [], vw: Number(m.vw) || 1, vh: Number(m.vh) || 1 });
          rectsWaiter.current = null;
        }
      });
    };
    browser.runtime.onConnect.addListener(onConnect);
    return () => browser.runtime.onConnect.removeListener(onConnect);
  }, []);

  // Follow page changes in the recorded tab: record the new page and re-attach the recorder.
  useEffect(() => {
    const onUpdated = (id: number, info: { status?: string }, tab: { url?: string; title?: string }) => {
      if (id !== tabId.current || info.status !== 'complete' || (state !== 'recording' && state !== 'paused')) return;
      const url = safeUrl(tab.url);
      if (!pausedRef.current && url && url !== lastUrl.current) addStep({ kind: 'navigate', title: `Go to “${(tab.title || new URL(url).host).slice(0, 80)}”`, url, selectorHint: '' });
      if (url) lastUrl.current = url;
      void inject(id).catch(() => setMsg({ tone: 'warning', text: 'ARGES cannot follow this page (no access to this site). Pause, or finish the guide.' }));
    };
    browser.tabs.onUpdated.addListener(onUpdated);
    return () => browser.tabs.onUpdated.removeListener(onUpdated);
  }, [state]);

  async function start() {
    setMsg(null);
    try {
      const t = await activeTarget();
      const origin = originOfUrl(t.url);
      if (!origin) throw new PageError('UNSUPPORTED_PAGE', 'Open the web page you want to record first.');
      // Following the guide across pages needs access to the site; ask now (this click is the user gesture).
      const allowed = (await hasSiteAccess(origin)) || (await browser.permissions.request({ origins: [originPattern(origin)] }).catch(() => false));
      tabId.current = t.tabId;
      pausedRef.current = false;
      lastUrl.current = safeUrl(t.url);
      await inject(t.tabId);
      setSteps([]);
      addStep({ kind: 'navigate', title: `Open “${new URL(t.url!).host}”`, url: lastUrl.current, selectorHint: '' });
      setState('recording');
      if (!allowed) setMsg({ tone: 'info', text: 'Recording this page only. Allow ARGES on this site to keep recording after the page changes.' });
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    }
  }

  function setPaused(p: boolean) {
    pausedRef.current = p;
    port.current?.postMessage({ type: p ? 'pause' : 'resume' });
    setState(p ? 'paused' : 'recording');
  }

  function stop() {
    try {
      port.current?.postMessage({ type: 'stop' });
      port.current?.disconnect();
    } catch {
      /* page already gone */
    }
    port.current = null;
    tabId.current = null;
  }
  useEffect(() => () => stop(), []);

  async function screenshot() {
    if (!shotConsent) return setAskConsent(true);
    setMsg(null);
    try {
      const t = await browser.tabs.get(tabId.current!);
      const rects = new Promise<{ rects: Box[]; vw: number; vh: number }>((res) => {
        rectsWaiter.current = res;
        setTimeout(() => res({ rects: [], vw: 1, vh: 1 }), 1500);
      });
      port.current?.postMessage({ type: 'rects' });
      const r = await rects;
      const src = await browser.tabs.captureVisibleTab(t.windowId!, { format: 'png' });
      setCapture({ src, ...r });
    } catch {
      setMsg({ tone: 'warning', text: 'Chrome did not allow a screenshot of this tab. Click the ARGES toolbar button while the page is showing, then try again.' });
    }
  }

  async function finish() {
    setMsg(null);
    try {
      const sops = getSops();
      const sop = await sops.create({ title: title.trim() || 'Recorded guide', steps: [] });
      const saved: SopStep[] = [];
      for (const s of steps) {
        const { png, ...rest } = s;
        saved.push({ ...rest, ...(png ? { imageId: await sops.addImage(sop.id, png) } : {}) });
      }
      await sops.save({ ...sop, steps: saved });
      stop();
      setState('saved');
      setMsg({ tone: 'success', text: `Saved “${sop.title}” with ${saved.length} steps.` });
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    }
  }

  const recording = state === 'recording' || state === 'paused';
  return (
    <div className="flex flex-col gap-3" aria-label="Guide recorder">
      <div className="flex items-center justify-between">
        <h2 className="text-section font-semibold">Record a guide</h2>
        <Button
          onClick={() => {
            stop();
            onClose();
          }}
        >
          {recording ? 'Discard' : 'Close'}
        </Button>
      </div>
      {state === 'idle' && (
        <>
          <TextField label="Guide title" placeholder="e.g. Submit a Northbridge application" value={title} onChange={(e) => setTitle(e.target.value)} />
          <p className="text-meta text-muted">
            Records the pages you open and what you click in this tab, until you press Finish. It notes which fields you fill in, never what you type, and skips
            password and one-time-code fields entirely. Use a demo account where you can.
          </p>
          <Button variant="primary" onClick={() => void start()}>
            <Circle className="size-4 fill-current text-error" aria-hidden /> Record this tab
          </Button>
        </>
      )}
      {recording && (
        <>
          <div role="status" className="flex items-center gap-2 text-body font-semibold">
            {state === 'recording' ? <Circle className="size-3 animate-pulse fill-current text-error" aria-hidden /> : <Pause className="size-3" aria-hidden />}
            {state === 'recording' ? 'Recording' : 'Paused: nothing is recorded'}
          </div>
          <div className="flex flex-wrap gap-2">
            {state === 'recording' ? (
              <Button onClick={() => setPaused(true)}>
                <Pause className="size-4" aria-hidden /> Pause
              </Button>
            ) : (
              <Button onClick={() => setPaused(false)}>
                <Play className="size-4" aria-hidden /> Resume
              </Button>
            )}
            <Button onClick={() => void screenshot()} disabled={state === 'paused'}>
              <Camera className="size-4" aria-hidden /> Add screenshot
            </Button>
            <Button variant="primary" onClick={() => void finish()}>
              <Square className="size-4" aria-hidden /> Finish
            </Button>
          </div>
          {askConsent && (
            <Notice tone="warning" title="Screenshots show everything in the tab">
              A screenshot captures all that is visible in this tab, including other people's details. You will black out private parts before it is saved.
              <div className="mt-2 flex gap-2">
                <Button
                  variant="primary"
                  onClick={() => {
                    setShotConsent(true);
                    setAskConsent(false);
                  }}
                >
                  I understand
                </Button>
                <Button onClick={() => setAskConsent(false)}>Not now</Button>
              </div>
            </Notice>
          )}
        </>
      )}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {state === 'saved' && (
        <Button variant="primary" onClick={() => void openWorkspace('/processbook')}>
          Open in ProcessBook
        </Button>
      )}
      {steps.length > 0 && state !== 'saved' && (
        <ol aria-label="Recorded steps" className="flex flex-col gap-1">
          {steps.map((s, i) => (
            <li key={s.id} className="flex items-start justify-between gap-2 rounded-control border border-line bg-surface px-2 py-1" data-step={s.kind}>
              <span className="text-body">
                {i + 1}. {s.title}
                {s.png && <span className="ml-1 text-meta text-muted">(screenshot)</span>}
              </span>
              <button type="button" aria-label={`Remove step ${i + 1}`} className="cursor-pointer p-1 text-muted hover:text-error" onClick={() => setSteps(steps.filter((x) => x.id !== s.id))}>
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      )}
      {capture && (
        <RedactionEditor
          src={capture.src}
          initial={(w, h) => scaleRects(capture.rects, capture.vw, capture.vh, w, h)}
          onCancel={() => {
            setCapture(null);
            setMsg({ tone: 'info', text: 'Screenshot discarded. Nothing was kept.' });
          }}
          onSave={(png) => {
            setCapture(null);
            setSteps((cur) => {
              if (!cur.length) return [{ id: crypto.randomUUID(), kind: 'manual', title: 'Screenshot', instruction: '', url: lastUrl.current, selectorHint: '', timestamp: new Date().toISOString(), notes: '', png }];
              const copy = [...cur];
              copy[copy.length - 1] = { ...copy[copy.length - 1]!, png };
              return copy;
            });
            setMsg({ tone: 'success', text: 'Redacted screenshot added to the last step.' });
          }}
        />
      )}
    </div>
  );
}
