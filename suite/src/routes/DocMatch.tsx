import { Download, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ClientPicker } from '../components/ClientPicker';
import { CheckResults, CheckSummary } from '../components/CheckResults';
import { Button, Card, EmptyState, Notice, PageHeader, TextField, formatDateTime } from '../components/ui';
import { documentObservations, getChecks, type Check } from '../modules/docmatch/checks';
import { RULE_VERSION, reportCsv, runChecks, type CheckSettings } from '../modules/docmatch/rules';
import { getRepos, type Client } from '../repositories/repos';
import { CANONICAL_FIELDS } from '../schemas/records';
import { useSelection } from '../state/selection';

export function DocMatch() {
  const [sel, setSel] = useSelection();
  return (
    <>
      <PageHeader
        title="DocMatch"
        description="Compare a client's profile with the values on a form page and the agency's readiness rules before anyone submits."
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_320px]">
        <Card className="p-6">
          <div className="mb-4 max-w-md">
            <ClientPicker value={sel.clientId} onChange={(id) => void setSel(id)} label="Current client" />
          </div>
          <ClientChecks key={sel.clientId ?? 'none'} clientId={sel.clientId} />
        </Card>
        <div className="flex flex-col gap-4">
          <RuleSettings />
          <Notice tone="info" title="How to check a form">
            Open the filled form, open the ARGES side panel and use the Check tab. It reads the page values and saves the result here.
          </Notice>
          <Notice tone="warning" title="What this does not do">
            DocMatch checks consistency only. It does not judge authenticity, fraud or eligibility, and it never changes the profile, the documents or the
            form. Document values come from passports read with SmartCopy; OCR values nobody has confirmed are never counted as a match.
          </Notice>
        </div>
      </div>
    </>
  );
}

function ClientChecks({ clientId }: { clientId: string | null }) {
  const [client, setClient] = useState<Client | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [current, setCurrent] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!clientId) return;
    void getRepos().getClient(clientId).then(setClient, () => setClient(null));
    void getChecks()
      .list(clientId)
      .then((list) => {
        setChecks(list);
        setCurrent(list[0] ?? null);
      });
  }, [clientId]);

  if (!clientId) return <EmptyState icon={ShieldCheck} title="No client selected">Choose a client to see their checks.</EmptyState>;
  if (!client) return null;

  async function runProfile() {
    if (!client) return;
    setBusy(true);
    try {
      const results = runChecks({ data: client.data, externalId: client.externalId, form: null, documents: await documentObservations(client.id), settings: await getChecks().settings() });
      const c = await getChecks().save({ clientId: client.id, results, source: null });
      setChecks((cs) => [c, ...cs]);
      setCurrent(c);
    } finally {
      setBusy(false);
    }
  }

  function exportReport() {
    if (!client || !current) return;
    const csv = reportCsv({ externalId: client.externalId, displayName: client.data.displayName, createdAt: current.createdAt, results: current.results, overrides: current.overrides, source: current.source });
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `arges-docmatch-${client.externalId.replace(/[^\w-]/g, '_')}-${current.createdAt.slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const update = (c: Check) => {
    setCurrent(c);
    setChecks((cs) => cs.map((x) => (x.id === c.id ? c : x)));
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} onClick={() => void runProfile()}>
          Check profile and documents
        </Button>
        <Button onClick={exportReport} disabled={!current}>
          <Download className="size-4" aria-hidden /> Export report
        </Button>
      </div>
      {!current ? (
        <p className="text-muted">No checks yet for this client.</p>
      ) : (
        <>
          <p className="text-meta text-muted">
            Checked {formatDateTime(current.createdAt)} · rules {current.ruleVersion}
            {current.source ? ` · page ${current.source.origin}${current.source.path}` : ' · profile and documents'}
          </p>
          <CheckSummary check={current} />
          <CheckResults check={current} onChange={update} />
        </>
      )}
      {checks.length > 1 && (
        <details>
          <summary className="cursor-pointer text-meta text-muted">Earlier checks ({checks.length - 1})</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {checks.map((c) => (
              <li key={c.id}>
                <button type="button" className="cursor-pointer text-meta text-primary underline" onClick={() => setCurrent(c)} aria-current={c.id === current?.id}>
                  {formatDateTime(c.createdAt)} {c.source ? `· ${c.source.origin}` : '· profile only'}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function RuleSettings() {
  const [s, setS] = useState<CheckSettings | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void getChecks().settings().then(setS), []);
  if (!s) return null;
  const toggle = (k: string) => setS({ ...s, requiredFields: s.requiredFields.includes(k) ? s.requiredFields.filter((x) => x !== k) : [...s.requiredFields, k] });
  async function save() {
    setError(null);
    try {
      await getChecks().saveSettings(s!);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    }
  }
  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="text-section font-semibold">Agency rules</h2>
      <TextField
        label="Passport must be valid for (months)"
        type="number"
        min={0}
        max={60}
        value={String(s.expiryMonths)}
        onChange={(e) => setS({ ...s, expiryMonths: Number(e.target.value) })}
        hint="Your agency's setting. Visa rules differ by country."
        error={error}
      />
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-body font-medium">Required profile fields</legend>
        {CANONICAL_FIELDS.map((f) => (
          <label key={f.key} className="flex items-center gap-2 text-meta">
            <input type="checkbox" className="size-4" checked={s.requiredFields.includes(f.key)} onChange={() => toggle(f.key)} />
            {f.label}
          </label>
        ))}
      </fieldset>
      <Button onClick={() => void save()}>{saved ? 'Saved' : 'Save rules'}</Button>
      <p className="text-meta text-muted">Rule set {RULE_VERSION}</p>
    </Card>
  );
}
