import { Eye, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { INTERVALS } from '../components/WatchPanel';
import { errorText } from '../components/FillPanel';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Notice, PageHeader, SelectField, Spinner, TextArea, TextField, CASE_STATUS_LABELS, formatDateTime } from '../components/ui';
import { displayHealth, HEALTH_LABELS, type Health } from '../modules/portalwatch/normalize';
import { getWatchRules, type WatchEvent, type WatchRule } from '../modules/portalwatch/rules';
import { chromeWatchDeps, runChecks, updateBadge } from '../modules/portalwatch/runner';
import { getRepos, type Case, type Client } from '../repositories/repos';

const TONE: Partial<Record<Health, 'success' | 'warning' | 'error' | 'neutral' | 'info'>> = {
  ok: 'success',
  changed: 'warning',
  login_required: 'error',
  selector_missing: 'error',
  no_access: 'error',
  error: 'error',
  stale: 'warning',
};

export function PortalWatch() {
  const [rules, setRules] = useState<WatchRule[] | null>(null);
  const [events, setEvents] = useState<WatchEvent[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [cases, setCases] = useState<Case[]>([]);
  const [msg, setMsg] = useState<{ tone: 'success' | 'warning' | 'error' | 'info'; text: string } | null>(null);
  const [editing, setEditing] = useState<WatchRule | null>(null);
  const [deleting, setDeleting] = useState<WatchRule | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  async function reload() {
    const repo = getWatchRules();
    const [rs, es, cs, ks] = await Promise.all([repo.list(), repo.events(), getRepos().listClients(), getRepos().listCases()]);
    setRules(rs);
    setEvents(es);
    setClients(cs);
    setCases(ks);
    setNow(Date.now());
    void updateBadge(repo).catch(() => undefined);
  }
  useEffect(() => {
    void reload();
    const t = window.setInterval(() => void reload(), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const client = (id: string) => clients.find((c) => c.id === id);
  const kase = (id: string) => cases.find((c) => c.id === id);

  async function checkNow(r: WatchRule) {
    setBusy(r.id);
    setMsg(null);
    try {
      const s = await runChecks(chromeWatchDeps(getWatchRules()), { onlyRuleId: r.id, force: true });
      const after = await getWatchRules().get(r.id);
      if (s.skipped.some((x) => x.reason === 'origin_throttled')) setMsg({ tone: 'info', text: 'This site was read less than a minute ago. Try again shortly.' });
      else if (s.events.length) setMsg({ tone: 'warning', text: `“${r.label}” changed. Review it below.` });
      else setMsg({ tone: after.health === 'ok' ? 'success' : 'warning', text: `${r.label}: ${HEALTH_LABELS[after.health]}.` });
      await reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function applySuggestion(ev: WatchEvent, r: WatchRule) {
    if (!ev.suggestion || !r.caseId) return;
    await getRepos().updateCase(r.caseId, { status: ev.suggestion.status });
    await getWatchRules().acknowledge(ev.id);
    await getWatchRules().acceptCurrent(r.id);
    setMsg({ tone: 'success', text: `Case status set to ${CASE_STATUS_LABELS[ev.suggestion.status]}.` });
    await reload();
  }

  const open = events.filter((e) => !e.acknowledgedAt);
  return (
    <>
      <PageHeader
        title="PortalWatch"
        description="Watches the status area of portal pages you keep open and tells you when it changes. It never reloads, logs in or submits, and it stops while Chrome is closed or ARGES is locked."
      />
      {!rules ? (
        <Spinner label="Loading watch rules" />
      ) : (
        <div className="flex flex-col gap-6">
          {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
          {open.length > 0 && (
            <Card className="flex flex-col gap-3 p-4">
              <h2 className="text-section font-semibold">Changes to review ({open.length})</h2>
              <ul className="flex flex-col gap-3" aria-label="Changes to review">
                {open.map((ev) => {
                  const r = rules.find((x) => x.id === ev.ruleId);
                  if (!r) return null;
                  const c = client(r.clientId);
                  return (
                    <li key={ev.id} className="rounded-control border border-warning/40 p-3" data-event={r.label}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">
                          {r.label} · {c ? `${c.externalId} · ${c.data.displayName}` : 'Unknown client'}
                        </span>
                        <span className="text-meta text-muted">{formatDateTime(ev.observedAt)}</span>
                      </div>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        <div>
                          <div className="text-meta text-muted">Before</div>
                          <p className="text-body line-through decoration-muted/50">{ev.before || '(empty)'}</p>
                        </div>
                        <div>
                          <div className="text-meta text-muted">Now</div>
                          <p className="text-body font-medium">{ev.after || '(empty)'}</p>
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {ev.suggestion && r.caseId && kase(r.caseId) && kase(r.caseId)!.status !== ev.suggestion.status && (
                          <Button variant="primary" onClick={() => void applySuggestion(ev, r)}>
                            Set case to “{CASE_STATUS_LABELS[ev.suggestion.status]}”
                          </Button>
                        )}
                        <Button
                          onClick={() =>
                            void (async () => {
                              await getWatchRules().acknowledge(ev.id);
                              await getWatchRules().acceptCurrent(r.id);
                              await reload();
                            })()
                          }
                        >
                          Mark as reviewed
                        </Button>
                      </div>
                      {ev.suggestion && <p className="mt-2 text-meta text-muted">Suggested because the new text {ev.suggestion.reason}. Nothing changes unless you choose it.</p>}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          {rules.length === 0 ? (
            <EmptyState icon={Eye} title="Nothing is watched yet">
              Open a client's portal page, open the ARGES side panel, choose the Watch tab and pick the status text.
            </EmptyState>
          ) : (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-body" aria-label="Watch rules">
                <thead>
                  <tr className="border-b border-line text-left text-meta text-muted">
                    <th className="p-3">Client</th>
                    <th className="p-3">Portal</th>
                    <th className="p-3">Watch target</th>
                    <th className="p-3">Last value</th>
                    <th className="p-3">Last checked</th>
                    <th className="p-3">Next eligible</th>
                    <th className="p-3">Health</th>
                    <th className="p-3"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((r) => {
                    const c = client(r.clientId);
                    const h = displayHealth(r, now);
                    return (
                      <tr key={r.id} className="border-b border-line align-top" data-rule={r.label}>
                        <td className="p-3">{c ? `${c.externalId}` : '—'}</td>
                        <td className="p-3">
                          <div>{new URL(r.url).host}</div>
                          {r.caseId && kase(r.caseId) && <div className="text-meta text-muted">{kase(r.caseId)!.data.institution}</div>}
                        </td>
                        <td className="p-3">
                          <div className="font-medium">{r.label}</div>
                          <div className="max-w-56 truncate text-meta text-muted" title={r.selector}>
                            {r.selector}
                          </div>
                        </td>
                        <td className="max-w-72 p-3">
                          <span className="line-clamp-3">{r.lastText || '—'}</span>
                        </td>
                        <td className="p-3 whitespace-nowrap">{r.lastChecked ? formatDateTime(r.lastChecked) : 'Never'}</td>
                        <td className="p-3 whitespace-nowrap">{!r.enabled ? '—' : r.nextEligibleAt <= now ? 'Now (when open)' : formatDateTime(new Date(r.nextEligibleAt).toISOString())}</td>
                        <td className="p-3">
                          <Badge tone={TONE[h] ?? 'neutral'}>{HEALTH_LABELS[h]}</Badge>
                        </td>
                        <td className="p-3">
                          <div className="flex flex-wrap justify-end gap-1">
                            <Button busy={busy === r.id} disabled={!r.enabled} onClick={() => void checkNow(r)} aria-label={`Check ${r.label} now`}>
                              <RefreshCw className="size-4" aria-hidden /> Check now
                            </Button>
                            <Button onClick={() => void getWatchRules().update(r.id, { enabled: !r.enabled }).then(reload)} aria-label={`${r.enabled ? 'Pause' : 'Resume'} ${r.label}`}>
                              {r.enabled ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />} {r.enabled ? 'Pause' : 'Resume'}
                            </Button>
                            <Button onClick={() => setEditing(r)}>Edit</Button>
                            <Button variant="danger" onClick={() => setDeleting(r)} aria-label={`Delete ${r.label}`}>
                              <Trash2 className="size-4" aria-hidden />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          )}
          <Notice tone="info" title="How checks work">
            ARGES reads a watched area only from a tab where that page is already open, at most at the chosen interval, never more than once a minute per site, and
            less often after failures. “Login required” and “Area not found” are never counted as a status change. Chrome alarms are not exact, and nothing is
            checked while Chrome is closed or ARGES is locked: this is not a 24/7 service.
          </Notice>
        </div>
      )}
      {editing && <EditRule rule={editing} cases={cases.filter((c) => c.clientId === editing.clientId)} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
      <ConfirmDialog
        open={!!deleting}
        title="Delete this watch rule?"
        confirmLabel="Delete rule"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const r = deleting;
          setDeleting(null);
          if (r) void getWatchRules().remove(r.id).then(reload);
        }}
      >
        Its change history is deleted too. The client, case and page are not affected.
      </ConfirmDialog>
    </>
  );
}

function EditRule({ rule, cases, onClose, onSaved }: { rule: WatchRule; cases: Case[]; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState(rule.label);
  const [caseId, setCaseId] = useState(rule.caseId);
  const [everyMin, setEveryMin] = useState(rule.interval);
  const [notify, setNotify] = useState(rule.notify);
  const [ignoreTimes, setIgnoreTimes] = useState(rule.ignore.timesAndDates);
  const [phrases, setPhrases] = useState(rule.ignore.phrases.join('\n'));
  const [selector, setSelector] = useState(rule.selector);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal open title={`Edit “${rule.label}”`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <TextField label="Name" value={label} onChange={(e) => setLabel(e.target.value)} />
        <SelectField label="Case" value={caseId} onChange={(e) => setCaseId(e.target.value)}>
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
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Chrome notification on change
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={ignoreTimes} onChange={(e) => setIgnoreTimes(e.target.checked)} /> Ignore times and dates
        </label>
        <TextArea label="Also ignore these phrases (one per line)" rows={3} value={phrases} onChange={(e) => setPhrases(e.target.value)} />
        <TextField label="Page area (CSS selector)" value={selector} onChange={(e) => setSelector(e.target.value)} hint="Pick it again from the side panel's Watch tab if the page was redesigned." />
        <p className="text-meta text-muted">Changing the area or the ignore rules starts a new baseline at the next check.</p>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() =>
              void (async () => {
                try {
                  if (notify && !rule.notify) await browser.permissions.request({ permissions: ['notifications'] }).catch(() => false);
                  await getWatchRules().update(rule.id, { label, caseId, interval: everyMin, notify, selector, ignore: { timesAndDates: ignoreTimes, phrases: phrases.split('\n').map((p) => p.trim()).filter(Boolean) } });
                  onSaved();
                } catch (e) {
                  setError(errorText(e));
                }
              })()
            }
          >
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}
