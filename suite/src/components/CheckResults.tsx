import { useState } from 'react';
import { STATUS_LABELS, summarize, type CheckStatus, type RuleResult } from '../modules/docmatch/rules';
import { getChecks, type Check } from '../modules/docmatch/checks';
import { maskValue } from '../modules/smartcopy/fields';
import { Badge, Button, formatDateTime, cx } from './ui';

const TONE: Record<CheckStatus, 'success' | 'error' | 'warning' | 'neutral'> = {
  match: 'success',
  mismatch: 'error',
  missing: 'warning',
  uncertain: 'warning',
  not_checked: 'neutral',
};

export function StatusBadge({ status, resolved }: { status: CheckStatus; resolved?: boolean }) {
  if (resolved) return <Badge tone="info">Resolved</Badge>;
  return <Badge tone={TONE[status]}>{STATUS_LABELS[status]}</Badge>;
}

export function CheckSummary({ check }: { check: Check }) {
  const s = summarize(check.results, check.overrides);
  return (
    <p className="flex flex-wrap gap-2 text-meta" aria-label="Check summary">
      <Badge tone="success">{s.match} match</Badge>
      <Badge tone="error">{s.mismatch} mismatch</Badge>
      <Badge tone="warning">{s.missing} missing</Badge>
      <Badge tone="warning">{s.uncertain} uncertain</Badge>
      <Badge tone="neutral">{s.not_checked} not checked</Badge>
      {s.resolved > 0 && <Badge tone="info">{s.resolved} resolved</Badge>}
    </p>
  );
}

const show = (r: RuleResult, v: string | null) => (v === null ? '—' : r.target === 'passportNumber' ? maskValue(v) : v);

/** Result list with "Resolve manually" (reason required). Compact for the side panel, grid in the workspace. */
export function CheckResults({ check, onChange, compact }: { check: Check; onChange: (c: Check) => void; compact?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [onlyIssues, setOnlyIssues] = useState(true);
  const overrideOf = (r: RuleResult) => check.overrides.find((o) => o.ruleId === r.id && o.fp === r.fp);
  const rows = check.results.filter((r) => !onlyIssues || (r.status !== 'match' && r.status !== 'not_checked'));

  async function resolve(r: RuleResult) {
    setError(null);
    try {
      onChange(await getChecks().resolve(check.id, r.id, reason));
      setOpen(null);
      setReason('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    }
  }
  async function undo(r: RuleResult) {
    onChange(await getChecks().unresolve(check.id, r.id));
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2 text-meta">
        <input type="checkbox" className="size-4" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> Show issues only
      </label>
      {!rows.length && <p className="text-meta text-muted">No issues found by these rules.{onlyIssues ? ' Untick “Show issues only” to see every check, including fields that were not checked.' : ''}</p>}
      {!compact && rows.length > 0 && (
        <div className="grid grid-cols-[minmax(10rem,1.2fr)_1fr_0.8fr_1fr_auto] gap-x-3 border-b border-line pb-1 text-meta font-semibold text-muted" aria-hidden>
          <span>Check</span>
          <span>Profile</span>
          <span>Document</span>
          <span>Form</span>
          <span>Status</span>
        </div>
      )}
      <ul className="flex flex-col gap-2" aria-label="Check results">
        {rows.map((r) => {
          const o = overrideOf(r);
          return (
            <li key={r.id} className={cx('rounded-control border border-line bg-surface p-2', !compact && 'p-3')} data-rule={r.id}>
              {compact ? (
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">{r.label}</p>
                    <p className="text-meta text-muted">
                      Profile: {show(r, r.profile)}
                      {r.kind === 'field' && <> · Page: {show(r, r.form)}</>}
                      {r.document !== null && <> · Document: {show(r, r.document)}</>}
                    </p>
                  </div>
                  <StatusBadge status={r.status} resolved={!!o} />
                </div>
              ) : (
                <div className="grid grid-cols-[minmax(10rem,1.2fr)_1fr_0.8fr_1fr_auto] items-start gap-x-3">
                  <span className="font-medium">{r.label}</span>
                  <span className="break-words">{show(r, r.profile)}</span>
                  <span className={r.document === null ? 'text-muted' : 'break-words'}>{r.document === null ? (r.kind === 'field' ? 'Not checked' : '—') : show(r, r.document)}</span>
                  <span className="break-words">{r.kind === 'field' ? show(r, r.form) : '—'}</span>
                  <StatusBadge status={r.status} resolved={!!o} />
                </div>
              )}
              <p className="mt-1 text-meta text-muted">{r.detail}</p>
              {o && (
                <p className="mt-1 text-meta">
                  Resolved by hand {formatDateTime(o.at)}: “{o.reason}”{' '}
                  <button type="button" className="cursor-pointer text-primary underline" onClick={() => void undo(r)}>
                    Undo
                  </button>
                </p>
              )}
              {!o && r.status !== 'match' && r.status !== 'not_checked' && (
                <>
                  {open === r.id ? (
                    <div className="mt-2 flex flex-col gap-2">
                      <label className="flex flex-col gap-1 text-meta font-medium">
                        Why is this acceptable?
                        <textarea rows={2} className="rounded-control border border-line bg-surface px-2 py-1 text-body" value={reason} onChange={(e) => setReason(e.target.value)} />
                      </label>
                      {error && <p className="text-meta text-error">{error}</p>}
                      <div className="flex gap-2">
                        <Button variant="primary" onClick={() => void resolve(r)} disabled={reason.trim().length < 3}>
                          Save resolution
                        </Button>
                        <Button variant="ghost" onClick={() => setOpen(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="mt-1 cursor-pointer text-meta text-primary underline"
                      onClick={() => {
                        setOpen(r.id);
                        setReason('');
                        setError(null);
                      }}
                    >
                      Resolve manually
                    </button>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
