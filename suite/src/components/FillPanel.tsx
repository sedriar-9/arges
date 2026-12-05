import { CheckCircle2, FormInput, RefreshCw, Save, ShieldCheck, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import { getDb } from '../repositories/db';
import { logActivity } from '../repositories/activity';
import { getRepos, type Client } from '../repositories/repos';
import { DATE_FORMATS, maskValue, type DateFormat } from '../modules/smartcopy/fields';
import { finishRow, isDateTarget, pathPatternOf, targetLabel, targetOptions, templateMappings, type PreviewRow } from '../modules/fill/match';
import { PageError, requestSiteAccess } from '../modules/fill/page';
import { saveTemplate } from '../modules/fill/templates';
import { assertFresh, scanForClient, type PageScan } from '../modules/fill/workflow';
import type { FillOutcome } from '../modules/fill/types';
import { Badge, Button, EmptyState, Notice, cx } from './ui';

const SKIP_LABELS: Record<string, string> = {
  password: 'password',
  hidden: 'hidden',
  otp: 'one-time code',
  captcha: 'CAPTCHA',
  payment: 'payment',
  file: 'file upload',
  unsupported: 'unsupported type',
  disabled: 'read-only or disabled',
};

/** Keep the page-scan state when the tab reloads or navigates: it is no longer valid. */
export function useTabInvalidation(ps: PageScan | null, onStale: () => void) {
  useEffect(() => {
    if (!ps) return;
    const on = (tabId: number, info: { status?: string; url?: string }) => {
      if (tabId === ps.session.tabId && (info.status === 'loading' || info.url)) onStale();
    };
    browser.tabs.onUpdated.addListener(on);
    return () => browser.tabs.onUpdated.removeListener(on);
  }, [ps, onStale]);
}

export function errorText(e: unknown): string {
  if (e instanceof PageError) return e.message;
  return e instanceof Error ? e.message : 'Something went wrong.';
}

/**
 * Side panel Fill (spec §4.3). Scan → preview → fill the ticked fields. The
 * parent keys it by client ID, so a client switch discards the preview.
 */
export function FillPanel({ clientId }: { clientId: string | null }) {
  const [client, setClient] = useState<Client | null>(null);
  const [ps, setPs] = useState<PageScan | null>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [busy, setBusy] = useState<'scan' | 'fill' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [outcomes, setOutcomes] = useState<FillOutcome[] | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [teach, setTeach] = useState(false);

  useEffect(() => {
    if (!clientId) return setClient(null);
    getRepos().getClient(clientId).then(setClient, () => setClient(null));
  }, [clientId]);

  const onStale = useMemo(() => () => setStale(true), []);
  useTabInvalidation(ps, onStale);

  if (!clientId) {
    return (
      <EmptyState icon={FormInput} title="No client selected">
        Choose a client above, open the form page in this window, then scan it.
      </EmptyState>
    );
  }

  async function scan() {
    if (!client) return;
    setBusy('scan');
    setError(null);
    setOutcomes(null);
    setSaved(null);
    setStale(false);
    try {
      const next = await scanForClient(client);
      setPs(next);
      setRows(next.rows);
    } catch (e) {
      setPs(null);
      setRows([]);
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function fill() {
    if (!ps || !client) return;
    const chosen = rows.filter((r) => r.selected && r.value !== null);
    setBusy('fill');
    setError(null);
    try {
      await assertFresh(ps, clientId);
      const out = await ps.session.fill(ps.scan, chosen.map((r) => ({ fid: r.fid, value: r.value! })));
      setOutcomes(out);
      const bad = out.some((o) => o.status !== 'filled');
      await logActivity(getDb(), 'sheetflow', 'fill', client.id, bad ? 'error' : 'ok');
    } catch (e) {
      if (e instanceof PageError && e.code === 'STALE') setStale(true);
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function saveMapping() {
    if (!ps) return;
    setBusy('save');
    setError(null);
    try {
      const mappings = templateMappings(rows);
      if (!mappings.length) throw new Error('Choose at least one field before saving.');
      const tpl = await saveTemplate(ps.scan.origin, pathPatternOf(ps.scan.path), mappings);
      setPs({ ...ps, template: tpl, drift: [] });
      setRows((rs) => rs.map((r) => (r.target ? { ...r, source: 'template', drift: undefined } : r)));
      setSaved(`Saved ${mappings.length} fields for ${ps.scan.origin} (version ${tpl.version}). Other clients will use them too.`);
      setTeach(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function allowSite() {
    if (!ps) return;
    try {
      const ok = await requestSiteAccess(ps.scan.origin);
      setPs({ ...ps, siteAllowed: ok });
    } catch (e) {
      setError(errorText(e));
    }
  }

  function update(fid: string, change: { target?: string | null; transform?: DateFormat; selected?: boolean }) {
    if (!client) return;
    setOutcomes(null);
    setRows((rs) =>
      rs.map((r) => {
        if (r.fid !== fid) return r;
        if (change.selected !== undefined) return { ...r, selected: change.selected && r.value !== null };
        const target = change.target !== undefined ? change.target : r.target;
        return finishRow(r.field, target, target ? 'manual' : 'none', target ? 100 : 0, client.data, client.externalId, change.transform ?? r.transform);
      }),
    );
  }

  const selected = rows.filter((r) => r.selected && r.value !== null);
  const outcomeOf = (fid: string) => outcomes?.find((o) => o.fid === fid);
  const options = client ? targetOptions(client.data) : [];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button variant={ps ? 'secondary' : 'primary'} busy={busy === 'scan'} onClick={() => void scan()} disabled={!client}>
          <RefreshCw className="size-4" aria-hidden /> {ps ? 'Scan again' : 'Scan this page'}
        </Button>
        {ps && (
          <Button variant={teach ? 'primary' : 'secondary'} onClick={() => setTeach(!teach)} aria-pressed={teach}>
            Teach fields
          </Button>
        )}
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {stale && ps && <Notice tone="warning" title="The page changed">This preview is out of date. Scan the page again before filling.</Notice>}
      {saved && <Notice tone="success">{saved}</Notice>}

      {!ps && !error && (
        <p className="text-meta text-muted">
          Open the form in this window and press Scan. ARGES only reads the page structure, fills nothing until you press Fill, and never submits.
          If ARGES has no access, click the ARGES toolbar button on that page and choose Open sidebar.
        </p>
      )}

      {ps && (
        <>
          <div className="flex flex-col gap-1 rounded-control border border-line bg-surface p-2 text-meta">
            <p className="truncate font-medium" title={ps.scan.url}>
              {ps.scan.title || ps.scan.origin}
            </p>
            <p className="text-muted">
              {ps.scan.origin} · {rows.length} fields found
              {ps.template ? ` · site template v${ps.template.version}` : ' · no site template yet'}
            </p>
            {!ps.siteAllowed && (
              <button type="button" className="self-start cursor-pointer text-primary underline" onClick={() => void allowSite()}>
                <ShieldCheck className="mr-1 inline size-3.5" aria-hidden />
                Always allow ARGES on this site
              </button>
            )}
          </div>

          {ps.drift.length > 0 && (
            <Notice tone="warning" title="This page changed since the template was saved">
              {ps.drift.length} saved field{ps.drift.length === 1 ? '' : 's'} could not be matched the same way. Check the rows marked “changed”, then save the
              mapping again.
            </Notice>
          )}

          {ps.scan.skipped.length > 0 && (
            <p className="text-meta text-muted">
              Left untouched: {ps.scan.skipped.length} field{ps.scan.skipped.length === 1 ? '' : 's'} (
              {Array.from(new Set(ps.scan.skipped.map((s) => SKIP_LABELS[s.reason] ?? s.reason))).join(', ')})
              {ps.scan.frames ? ` · ${ps.scan.frames} embedded frame${ps.scan.frames === 1 ? '' : 's'} not scanned` : ''}.
            </p>
          )}

          <ul className="flex flex-col gap-2" aria-label="Fill preview">
            {rows.map((r) => {
              const o = outcomeOf(r.fid);
              const secret = r.target === 'passportNumber';
              const showFormat = teach && r.target && client && isDateTarget(r.target, client.data) && r.field.kind !== 'date';
              return (
                <li key={r.fid} className={cx('flex flex-col gap-1 rounded-control border bg-surface p-2', r.review ? 'border-warning/50' : 'border-line')} data-fid={r.fid}>
                  <div className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1 size-4 shrink-0"
                      checked={r.selected}
                      disabled={r.value === null}
                      onChange={(e) => update(r.fid, { selected: e.target.checked })}
                      aria-label={`Fill ${r.field.label || 'field'}`}
                    />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-body font-medium" title={r.field.label}>
                        {r.field.label.replace(/\s*\*$/, '') || '(no label)'}
                        {r.field.required && <span className="text-error" aria-label="required"> *</span>}
                      </span>
                      {teach ? (
                        <select
                          aria-label={`Client field for ${r.field.label || 'field'}`}
                          className="mt-1 min-h-9 rounded-control border border-line bg-surface px-2 text-meta"
                          value={r.target ?? ''}
                          onChange={(e) => update(r.fid, { target: e.target.value || null })}
                        >
                          <option value="">Don’t fill</option>
                          {options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-meta text-muted">
                          {r.target ? `${client ? targetLabel(r.target, client.data) : r.target} · ${sourceLabel(r.source)}` : 'Not matched · left untouched'}
                        </span>
                      )}
                      {showFormat && (
                        <select
                          aria-label={`Date format for ${r.field.label || 'field'}`}
                          className="mt-1 min-h-9 rounded-control border border-line bg-surface px-2 text-meta"
                          value={r.transform ?? ''}
                          onChange={(e) => update(r.fid, { transform: e.target.value as DateFormat })}
                        >
                          <option value="" disabled>
                            Date format…
                          </option>
                          {DATE_FORMATS.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                      )}
                      {r.value !== null && (
                        <span className="mt-0.5 break-words font-mono text-meta" data-testid="fill-value">
                          {secret ? maskValue(r.value) : r.field.kind === 'select' ? (r.field.options?.find((x) => x.value === r.value)?.text ?? r.value) : r.value}
                        </span>
                      )}
                      {r.review && <span className="text-meta text-warning">{r.drift ? 'Changed: ' : ''}{r.review}</span>}
                    </div>
                    {o && (
                      <span className="shrink-0" title={o.message}>
                        {o.status === 'filled' ? (
                          <Badge tone="success">
                            <CheckCircle2 className="mr-1 size-3" aria-hidden />
                            Filled
                          </Badge>
                        ) : (
                          <Badge tone="error">
                            <XCircle className="mr-1 size-3" aria-hidden />
                            {o.status === 'missing' ? 'Gone' : 'Failed'}
                          </Badge>
                        )}
                      </span>
                    )}
                  </div>
                  {o && o.status !== 'filled' && <span className="text-meta text-error">{o.message}</span>}
                </li>
              );
            })}
          </ul>

          <div className="sticky bottom-0 flex flex-col gap-2 border-t border-line bg-bg pt-2">
            {outcomes && (
              <Notice tone={outcomes.every((o) => o.status === 'filled') ? 'success' : 'warning'}>
                Filled {outcomes.filter((o) => o.status === 'filled').length} of {outcomes.length}. Check the page, then submit it yourself.
              </Notice>
            )}
            <Button variant="primary" busy={busy === 'fill'} disabled={!selected.length || stale} onClick={() => void fill()}>
              Fill {selected.length} selected field{selected.length === 1 ? '' : 's'}
            </Button>
            {teach && (
              <Button busy={busy === 'save'} onClick={() => void saveMapping()}>
                <Save className="size-4" aria-hidden /> Save mapping for this site
              </Button>
            )}
            <p className="text-center text-meta text-muted">ARGES never presses submit.</p>
          </div>
        </>
      )}
    </div>
  );
}

function sourceLabel(s: PreviewRow['source']): string {
  return { template: 'from saved template', autocomplete: 'from page hint', name: 'from field name', label: 'from label', manual: 'set by you', none: '' }[s];
}
