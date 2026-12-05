import { CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Spinner, cx, formatDateTime } from '../components/ui';
import { CANONICAL_FIELDS } from '../schemas/records';
import { commitImport, listImports, type ImportResult } from '../modules/sheetflow/commit';
import { ORDER_LABELS, dateEvidence, type DateOrder } from '../modules/sheetflow/dates';
import { isDateTarget, suggestMapping, validateMapping, type ColumnMapping, type MappingTarget } from '../modules/sheetflow/mapping';
import { buildPlan, headersOf, planCounts, type ImportPlan, type RowAction } from '../modules/sheetflow/plan';
import { readSpreadsheet } from '../modules/sheetflow/read';
import { ImportFileError, columnName, type Workbook } from '../modules/sheetflow/table';
import { getRepos } from '../repositories/repos';
import { useAsync } from '../state/useAsync';
import { Link } from './router';
import { SiteTemplates } from '../components/SiteTemplates';

type Step = 'file' | 'sheet' | 'map' | 'review' | 'done';
const STEPS: { id: Step; label: string }[] = [
  { id: 'file', label: 'File' },
  { id: 'sheet', label: 'Sheet & headers' },
  { id: 'map', label: 'Map & validate' },
  { id: 'review', label: 'Preview' },
  { id: 'done', label: 'Done' },
];

function encodeTarget(t: MappingTarget): string {
  if (t.kind === 'field') return `field:${t.key}`;
  if (t.kind === 'custom') return `custom:${t.type}`;
  return t.kind;
}

export function SheetFlow() {
  const [step, setStep] = useState<Step>('file');
  const [wb, setWb] = useState<Workbook | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping>([]);
  const [generateIds, setGenerateIds] = useState(false);
  const [dateOrders, setDateOrders] = useState<Record<number, DateOrder | null>>({});
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const imports = useAsync(() => listImports(), [result?.importId]);

  const sheet = wb?.sheets[sheetIndex];
  const headers = useMemo(() => (sheet ? headersOf(sheet, headerRow) : []), [sheet, headerRow]);
  const dataRows = useMemo(() => (sheet ? sheet.rows.slice(headerRow + 1) : []), [sheet, headerRow]);

  function reset() {
    setStep('file');
    setWb(null);
    setPlan(null);
    setError(null);
    setResult(null);
    setMapping([]);
    setDateOrders({});
    setGenerateIds(false);
  }

  async function onFile(file: File) {
    setBusy(true);
    setError(null);
    try {
      const book = await readSpreadsheet(file.name, new Uint8Array(await file.arrayBuffer()));
      setWb(book);
      setSheetIndex(0);
      const first = book.sheets[0]!.rows.findIndex((r) => r.some((c) => c.text.trim()));
      setHeaderRow(Math.max(first, 0));
      setStep('sheet');
    } catch (e) {
      setError(e instanceof ImportFileError ? e.message : 'The file could not be read.');
    } finally {
      setBusy(false);
    }
  }

  function toMapping() {
    setMapping(suggestMapping(headers));
    setDateOrders({});
    setStep('map');
  }

  const problems = step === 'map' ? validateMapping(mapping, headers, { generateIds }) : [];
  const dateColumns = mapping
    .map((m, i) => ({ m, i }))
    .filter(({ m, i }) => isDateTarget(m) && dataRows.some((r) => r[i] && r[i]!.kind !== 'date' && r[i]!.text.trim()))
    .map(({ i }) => ({ i, evidence: dateEvidence(dataRows.map((r) => (r[i]?.kind === 'date' ? '' : (r[i]?.text ?? '')))) }))
    .filter((d) => d.evidence.needsOrder > 0 || d.evidence.invalid.length > 0);
  const missingOrders = dateColumns.filter((d) => d.evidence.needsOrder > 0 && !dateOrders[d.i]);

  async function toReview() {
    setBusy(true);
    setError(null);
    try {
      const existing = await getRepos().listClients();
      setPlan(buildPlan({ table: sheet!, headerRow, mapping, dateOrders, generateIds, existing }));
      setStep('review');
    } catch {
      setError('The preview could not be built.');
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    if (!plan || !wb) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await commitImport(plan, wb.sourceName));
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? `${e.message}` : 'The import failed. Nothing was imported.');
    } finally {
      setBusy(false);
    }
  }

  const counts = plan ? planCounts(plan) : null;
  const visibleRows = plan ? plan.rows.filter((r) => !onlyAttention || r.issues.length || r.duplicate) : [];

  return (
    <>
      <PageHeader title="SheetFlow" description="Import clients from a CSV or Excel (.xlsx) file. Everything is read on this computer." />
      <ol className="mb-6 flex flex-wrap gap-2" aria-label="Import steps">
        {STEPS.map((s, i) => {
          const at = STEPS.findIndex((x) => x.id === step);
          return (
            <li key={s.id} aria-current={s.id === step ? 'step' : undefined} className={cx('rounded-full px-3 py-1 text-meta', i === at ? 'bg-primary text-on-primary' : i < at ? 'bg-primary-soft text-primary' : 'bg-surface-2 text-muted')}>
              {i + 1}. {s.label}
            </li>
          );
        })}
      </ol>
      {error && (
        <div className="mb-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      {step === 'file' && (
        <Card className="p-6">
          <label className="flex cursor-pointer flex-col items-center gap-3 rounded-card border-2 border-dashed border-line p-10 text-center hover:border-primary">
            <Upload className="size-8 text-muted" aria-hidden />
            <span className="text-section font-semibold">Choose a spreadsheet</span>
            <span className="text-muted">.csv or .xlsx, up to 20 MB and 5,000 rows. Formulas and macros are never run.</span>
            <input
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="sr-only"
              aria-label="Spreadsheet file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onFile(f);
                e.target.value = '';
              }}
            />
          </label>
          {busy && <Spinner label="Reading file" />}
        </Card>
      )}

      {step === 'sheet' && wb && sheet && (
        <Card className="flex flex-col gap-4 p-6">
          {wb.warnings.map((w) => (
            <Notice key={w} tone="warning">
              {w}
            </Notice>
          ))}
          <div className="flex flex-wrap gap-4">
            {wb.sheets.length > 1 && (
              <label className="flex flex-col gap-1">
                <span className="font-medium">Sheet</span>
                <select value={sheetIndex} onChange={(e) => setSheetIndex(Number(e.target.value))} className="min-h-10 rounded-control border border-line bg-surface px-3">
                  {wb.sheets.map((s, i) => (
                    <option key={s.name} value={i}>
                      {s.name} ({s.rows.length} rows)
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex flex-col gap-1">
              <span className="font-medium">Header row</span>
              <input type="number" min={1} max={Math.min(sheet.rows.length, 50)} value={headerRow + 1} onChange={(e) => setHeaderRow(Math.max(0, Number(e.target.value) - 1))} className="min-h-10 w-28 rounded-control border border-line bg-surface px-3" />
            </label>
          </div>
          <PreviewTable rows={sheet.rows.slice(0, 10)} headerRow={headerRow} />
          <p className="text-meta text-muted">{Math.max(dataRows.length, 0)} rows below the header.</p>
          <div className="flex gap-2">
            <Button onClick={reset}>Back</Button>
            <Button variant="primary" onClick={toMapping} disabled={!dataRows.length}>
              Continue
            </Button>
          </div>
        </Card>
      )}

      {step === 'map' && sheet && (
        <Card className="flex flex-col gap-4 p-6">
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-line text-meta text-muted">
                <tr>
                  <th className="py-2 pr-4 font-medium">Column</th>
                  <th className="py-2 pr-4 font-medium">Examples</th>
                  <th className="py-2 pr-4 font-medium">Import as</th>
                </tr>
              </thead>
              <tbody>
                {headers.map((h, i) => {
                  const m = mapping[i] ?? { kind: 'ignore' };
                  return (
                    <tr key={i} className="border-b border-line align-top last:border-0">
                      <td className="py-2 pr-4 font-medium">
                        {h} <span className="text-meta text-muted">({columnName(i)})</span>
                      </td>
                      <td className="max-w-72 py-2 pr-4 text-meta text-muted">
                        {dataRows
                          .slice(0, 3)
                          .map((r) => r[i]?.text)
                          .filter(Boolean)
                          .map((v, j) => (
                            <span key={j} className="block truncate font-mono">
                              {v}
                            </span>
                          ))}
                      </td>
                      <td className="py-2 pr-4">
                        <select
                          aria-label={`Import ${h} as`}
                          value={encodeTarget(m)}
                          onChange={(e) => {
                            const v = e.target.value;
                            const next: MappingTarget =
                              v === 'ignore' ? { kind: 'ignore' } : v === 'externalId' ? { kind: 'externalId' } : v.startsWith('custom:') ? { kind: 'custom', type: v.slice(7) as 'text', label: h } : { kind: 'field', key: v.slice(6) as never };
                            setMapping(mapping.map((x, j) => (j === i ? next : x)));
                          }}
                          className="min-h-10 rounded-control border border-line bg-surface px-2"
                        >
                          <option value="ignore">Don’t import</option>
                          <option value="externalId">Client ID</option>
                          <optgroup label="Client fields">
                            {CANONICAL_FIELDS.map((f) => (
                              <option key={f.key} value={`field:${f.key}`}>
                                {f.label}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Custom field">
                            <option value="custom:text">Custom text</option>
                            <option value="custom:date">Custom date</option>
                            <option value="custom:number">Custom number</option>
                          </optgroup>
                        </select>
                        {m.kind === 'custom' && (
                          <input
                            aria-label={`Name for custom field from ${h}`}
                            value={m.label}
                            onChange={(e) => setMapping(mapping.map((x, j) => (j === i ? { ...m, label: e.target.value } : x)))}
                            className="mt-1 block min-h-10 rounded-control border border-line bg-surface px-2"
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4" checked={generateIds} onChange={(e) => setGenerateIds(e.target.checked)} />
            Create client IDs for rows without one (IMP-date-number)
          </label>
          <Notice tone="info">Names are never split automatically. Map given and family name columns if your file has them.</Notice>
          {dateColumns.map(({ i, evidence }) => (
            <fieldset key={i} className="flex flex-col gap-2 rounded-control border border-line p-4">
              <legend className="px-1 font-medium">How are dates written in “{headers[i]}”?</legend>
              <p className="text-meta text-muted">
                Examples:{' '}
                {dataRows
                  .map((r) => r[i]?.text)
                  .filter(Boolean)
                  .slice(0, 4)
                  .join(', ')}
                {evidence.possible.length === 1 && evidence.needsOrder > 0 && ` · Only “${ORDER_LABELS[evidence.possible[0]!]}” fits every value.`}
                {evidence.possible.length === 0 && evidence.needsOrder > 0 && ' · No single order fits every value; mismatches will be flagged.'}
              </p>
              {evidence.needsOrder > 0 &&
                (['DMY', 'MDY', 'YMD'] as DateOrder[]).map((o) => (
                  <label key={o} className="flex items-center gap-2">
                    <input type="radio" name={`order-${i}`} className="size-4" checked={dateOrders[i] === o} onChange={() => setDateOrders({ ...dateOrders, [i]: o })} />
                    {ORDER_LABELS[o]}
                  </label>
                ))}
              {evidence.invalid.length > 0 && (
                <Notice tone="warning">
                  {evidence.invalid.length} values are not dates (for example “{evidence.invalid[0]}”). Those rows will need fixing in the file.
                </Notice>
              )}
            </fieldset>
          ))}
          {problems.map((p) => (
            <Notice key={p.message} tone="error">
              {p.message}
            </Notice>
          ))}
          <div className="flex gap-2">
            <Button onClick={() => setStep('sheet')}>Back</Button>
            <Button variant="primary" busy={busy} disabled={problems.length > 0 || missingOrders.length > 0} onClick={() => void toReview()}>
              Preview import
            </Button>
          </div>
          {missingOrders.length > 0 && <p className="text-meta text-muted">Choose how dates are written before continuing.</p>}
        </Card>
      )}

      {step === 'review' && plan && counts && (
        <Card className="flex flex-col gap-4 p-6">
          <p>
            Nothing is saved until you click Import. <strong>{counts.create}</strong> new, <strong>{counts.merge}</strong> merged, <strong>{counts.skip}</strong> skipped
            {counts.errors > 0 && <>, {counts.errors} with problems</>}
            {counts.duplicates > 0 && <>, {counts.duplicates} possible duplicates</>}.
          </p>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4" checked={onlyAttention} onChange={(e) => setOnlyAttention(e.target.checked)} />
            Show only rows with problems or duplicates
          </label>
          <div className="max-h-[60vh] overflow-auto rounded-control border border-line">
            <table className="w-full text-left">
              <thead className="sticky top-0 border-b border-line bg-surface-2 text-meta text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Row</th>
                  <th className="px-3 py-2 font-medium">Client ID</th>
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Check</th>
                  <th className="px-3 py-2 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((r) => (
                  <tr key={r.rowNumber} className="border-b border-line align-top last:border-0">
                    <td className="px-3 py-2 text-muted">{r.rowNumber}</td>
                    <td className="px-3 py-2 font-mono text-meta">
                      {r.externalId || '–'} {r.idGenerated && <Badge tone="neutral">new ID</Badge>}
                    </td>
                    <td className="px-3 py-2">{r.data.displayName}</td>
                    <td className="px-3 py-2 text-meta">
                      {r.issues.map((i, k) => (
                        <p key={k} className={i.severity === 'error' ? 'text-error' : 'text-warning'}>
                          {i.severity === 'error' ? 'Problem: ' : 'Note: '}
                          {i.message}
                        </p>
                      ))}
                      {r.duplicate && (
                        <p>
                          Matches{' '}
                          <Link to={`/clients/${r.duplicate.clientId}`} className="text-primary hover:underline" target="_blank">
                            {r.duplicate.displayName} ({r.duplicate.externalId})
                          </Link>{' '}
                          by {r.duplicate.reason === 'id' ? 'client ID' : r.duplicate.reason === 'passport' ? 'passport number' : 'email'}
                          {r.changes.length > 0 && <span className="text-muted"> · merge would change {r.changes.map((c) => c.label).join(', ')}</span>}
                        </p>
                      )}
                      {!r.issues.length && !r.duplicate && <span className="text-success">Ready</span>}
                    </td>
                    <td className="px-3 py-2">
                      <select
                        aria-label={`Action for row ${r.rowNumber}`}
                        value={r.action}
                        disabled={r.allowed.length === 1}
                        onChange={(e) => setPlan({ ...plan, rows: plan.rows.map((x) => (x.rowNumber === r.rowNumber ? { ...x, action: e.target.value as RowAction } : x)) })}
                        className="min-h-10 rounded-control border border-line bg-surface px-2"
                      >
                        {r.allowed.map((a) => (
                          <option key={a} value={a}>
                            {a === 'new' ? 'Create new' : a === 'merge' ? 'Merge into existing' : 'Skip'}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => setStep('map')}>Back</Button>
            <Button variant="primary" busy={busy} disabled={counts.create + counts.merge === 0} onClick={() => void commit()}>
              Import {counts.create + counts.merge} clients
            </Button>
          </div>
        </Card>
      )}

      {step === 'done' && result && (
        <Card>
          <EmptyState
            icon={CheckCircle2}
            title="Import complete"
            action={
              <div className="flex gap-2">
                <Link to="/clients" className="inline-flex min-h-10 items-center rounded-control bg-primary px-4 font-medium text-on-primary">
                  View clients
                </Link>
                <Button onClick={reset}>Import another file</Button>
              </div>
            }
          >
            {result.created} created, {result.merged} merged, {result.skipped} skipped.
          </EmptyState>
        </Card>
      )}

      <Card className="mt-6 overflow-hidden">
        <h2 className="p-4 text-section font-semibold">Recent imports</h2>
        {!imports.data?.length ? (
          <p className="px-4 pb-4 text-muted">No imports yet.</p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-y border-line bg-surface-2 text-meta text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">When</th>
                <th className="px-4 py-2 font-medium">File</th>
                <th className="px-4 py-2 font-medium">Created</th>
                <th className="px-4 py-2 font-medium">Merged</th>
                <th className="px-4 py-2 font-medium">Skipped</th>
              </tr>
            </thead>
            <tbody>
              {imports.data.map((i) => (
                <tr key={i.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2 text-muted">{formatDateTime(i.createdAt)}</td>
                  <td className="px-4 py-2">
                    <FileSpreadsheet className="mr-1 inline size-4 text-muted" aria-hidden />
                    {i.sourceName}
                  </td>
                  <td className="px-4 py-2">{i.counts.created}</td>
                  <td className="px-4 py-2">{i.counts.merged}</td>
                  <td className="px-4 py-2">{i.counts.skipped}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <p className="mt-2 text-meta text-muted">Imported files themselves are not stored.</p>
      <SiteTemplates />
    </>
  );
}

function PreviewTable({ rows, headerRow }: { rows: Workbook['sheets'][number]['rows']; headerRow: number }) {
  const width = Math.min(Math.max(0, ...rows.map((r) => r.length)), 12);
  return (
    <div className="overflow-x-auto rounded-control border border-line">
      <table className="w-full text-left text-meta">
        <thead className="bg-surface-2 text-muted">
          <tr>
            <th className="px-2 py-1 font-medium">#</th>
            {Array.from({ length: width }, (_, i) => (
              <th key={i} className="px-2 py-1 font-medium">
                {columnName(i)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className={cx('border-t border-line', ri === headerRow && 'bg-primary-soft font-semibold')}>
              <td className="px-2 py-1 text-muted">{ri + 1}</td>
              {Array.from({ length: width }, (_, i) => (
                <td key={i} className="max-w-48 truncate px-2 py-1 font-mono">
                  {r[i]?.kind === 'formula-no-value' ? <span className="text-error">formula?</span> : (r[i]?.kind === 'date' ? r[i]?.iso : r[i]?.text)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

