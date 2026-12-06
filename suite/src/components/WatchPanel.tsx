import { Eye, MousePointerClick } from 'lucide-react';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { activeTarget, originPattern, PageError } from '../modules/fill/page';
import { DEFAULT_INTERVAL_MIN, displayHealth, HEALTH_LABELS, normalize } from '../modules/portalwatch/normalize';
import { pickAreaInPage, type PickResult } from '../modules/portalwatch/page';
import { getWatchRules, type WatchRule } from '../modules/portalwatch/rules';
import { getRepos, type Case } from '../repositories/repos';
import { openWorkspace } from './VaultGate';
import { errorText } from './FillPanel';
import { Badge, Button, EmptyState, Notice, SelectField, TextField } from './ui';

export const INTERVALS = [
  { min: 15, label: 'Every 15 minutes' },
  { min: 30, label: 'Every 30 minutes' },
  { min: 60, label: 'Every hour' },
  { min: 240, label: 'Every 4 hours' },
  { min: 1440, label: 'Once a day' },
];

interface Picked {
  url: string;
  origin: string;
  selector: string;
  text: string;
  title: string;
}

/** Side panel Watch (spec §4.8): pick the status area on the open portal page and save a rule. */
export function WatchPanel({ clientId, caseId }: { clientId: string | null; caseId: string | null }) {
  const [cases, setCases] = useState<Case[]>([]);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [label, setLabel] = useState('Application status');
  const [kase, setKase] = useState(caseId ?? '');
  const [everyMin, setEveryMin] = useState(DEFAULT_INTERVAL_MIN);
  const [notify, setNotify] = useState(true);
  const [ignoreTimes, setIgnoreTimes] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'warning' | 'error' | 'info'; text: string } | null>(null);
  const [rules, setRules] = useState<WatchRule[]>([]);

  useEffect(() => {
    if (!clientId) return;
    void getRepos().listCases(clientId).then(setCases);
    void getWatchRules().list(clientId).then(setRules);
  }, [clientId]);

  if (!clientId) {
    return (
      <EmptyState icon={Eye} title="No client selected">
        Choose a client, open their portal page, then pick the status text to watch.
      </EmptyState>
    );
  }

  async function pick() {
    setMsg(null);
    setBusy(true);
    try {
      const t = await activeTarget();
      const url = t.url;
      if (!url || !/^https?:/.test(url)) throw new PageError('UNSUPPORTED_PAGE', 'Open the portal page in this window first.');
      setMsg({ tone: 'info', text: 'Click the status text on the page. Press Esc there to cancel.' });
      let res: PickResult | undefined;
      try {
        const [r] = await browser.scripting.executeScript({ target: { tabId: t.tabId }, func: pickAreaInPage });
        res = r?.result as PickResult | undefined;
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        throw new PageError(/cannot access|permission|host/i.test(m) ? 'NO_ACCESS' : 'FAILED', /cannot access|permission|host/i.test(m) ? 'ARGES has no access to this page yet. Click the ARGES toolbar button while it is open, then try again.' : 'ARGES could not reach this page.');
      }
      if (!res) throw new PageError('FAILED', 'The page did not answer.');
      if (!res.ok) {
        setMsg({ tone: 'warning', text: res.reason === 'form_field' ? 'That is a form field. Choose text that shows the status instead.' : res.reason === 'timeout' ? 'Nothing was chosen. Try again.' : 'Cancelled.' });
        return;
      }
      setPicked({ url, origin: new URL(url).origin, selector: res.selector, text: res.text, title: res.title });
      setMsg(null);
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!picked) return;
    setMsg(null);
    // Ask first, straight from the click: Chrome only shows the prompt for a user gesture.
    let granted = false;
    try {
      granted = await browser.permissions.request({ origins: [originPattern(picked.origin)], ...(notify ? { permissions: ['notifications'] } : {}) });
    } catch {
      granted = false;
    }
    if (!granted && !(await browser.permissions.contains({ origins: [originPattern(picked.origin)] }))) {
      setMsg({ tone: 'warning', text: 'PortalWatch needs permission to read this site so it can check it later. Nothing was saved.' });
      return;
    }
    try {
      const rule = await getWatchRules().create({ clientId: clientId!, caseId: kase, url: picked.url, selector: picked.selector, label, interval: everyMin, notify, ignore: { timesAndDates: ignoreTimes, phrases: [] }, initialText: picked.text });
      setRules(await getWatchRules().list(clientId!));
      setPicked(null);
      setMsg({ tone: 'success', text: `Watching “${rule.label}”. ARGES reads it while this page is open in a tab, at most ${INTERVALS.find((i) => i.min === rule.interval)?.label.toLowerCase() ?? `every ${rule.interval} minutes`}.` });
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    }
  }

  const here = rules;
  return (
    <div className="flex flex-col gap-3">
      {!picked ? (
        <>
          <p className="text-body">Open the portal page that shows the application status, then pick the part of the page to watch.</p>
          <Button variant="primary" busy={busy} onClick={() => void pick()}>
            <MousePointerClick className="size-4" aria-hidden /> Pick the status area
          </Button>
        </>
      ) : (
        <>
          <div className="rounded-control border border-line bg-surface p-3">
            <div className="text-meta text-muted">Text ARGES will compare</div>
            <p className="mt-1 max-h-40 overflow-y-auto text-body" data-testid="watch-preview">
              {normalize(picked.text, { timesAndDates: ignoreTimes, phrases: [] }) || <em className="text-muted">(empty)</em>}
            </p>
          </div>
          <label className="flex items-center gap-2 text-body">
            <input type="checkbox" checked={ignoreTimes} onChange={(e) => setIgnoreTimes(e.target.checked)} /> Ignore times and dates (e.g. “Last updated 10:42”)
          </label>
          <TextField label="Name" value={label} onChange={(e) => setLabel(e.target.value)} />
          <SelectField label="Case" value={kase} onChange={(e) => setKase(e.target.value)}>
            <option value="">No case</option>
            {cases.map((c) => (
              <option key={c.id} value={c.id}>
                {c.data.institution}
              </option>
            ))}
          </SelectField>
          <SelectField label="Check" value={String(everyMin)} onChange={(e) => setEveryMin(Number(e.target.value))}>
            {INTERVALS.map((i) => (
              <option key={i.min} value={i.min}>
                {i.label}
              </option>
            ))}
          </SelectField>
          <label className="flex items-center gap-2 text-body">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Show a Chrome notification when it changes
          </label>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void save()}>
              Save watch rule
            </Button>
            <Button onClick={() => setPicked(null)}>Cancel</Button>
          </div>
          <p className="text-meta text-muted">Saving asks Chrome to let ARGES read this site, so it can check the page while it is open. ARGES never reloads, logs in or submits.</p>
        </>
      )}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {here.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-body font-semibold">Watched for this client</h3>
          <ul className="flex flex-col gap-1">
            {here.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 rounded-control border border-line px-2 py-1">
                <span className="min-w-0 truncate text-body">{r.label}</span>
                <Badge tone={r.health === 'changed' ? 'warning' : 'neutral'}>{HEALTH_LABELS[displayHealth(r, Date.now())]}</Badge>
              </li>
            ))}
          </ul>
          <button type="button" className="self-start cursor-pointer text-meta text-primary underline" onClick={() => void openWorkspace('/portalwatch')}>
            Open PortalWatch
          </button>
        </div>
      )}
    </div>
  );
}
