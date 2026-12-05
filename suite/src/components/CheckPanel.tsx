import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getRepos, type Client } from '../repositories/repos';
import { documentObservations, getChecks, type Check } from '../modules/docmatch/checks';
import { runChecks } from '../modules/docmatch/rules';
import { observeForm, scanForClient } from '../modules/fill/workflow';
import { CheckResults, CheckSummary } from './CheckResults';
import { errorText } from './FillPanel';
import { Button, EmptyState, Notice } from './ui';

/** Side panel Check (spec §4.4): compares the open form with the client profile. Read-only on the page. */
export function CheckPanel({ clientId }: { clientId: string | null }) {
  const [client, setClient] = useState<Client | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clientId) return setClient(null);
    getRepos().getClient(clientId).then(setClient, () => setClient(null));
  }, [clientId]);

  if (!clientId) {
    return (
      <EmptyState icon={ShieldCheck} title="No client selected">
        Choose a client, open the filled form, then check it against the profile.
      </EmptyState>
    );
  }

  async function run(withPage: boolean) {
    if (!client) return;
    setBusy(true);
    setError(null);
    try {
      let form = null;
      let source = null;
      if (withPage) {
        const ps = await scanForClient(client);
        form = await observeForm(ps);
        source = { origin: ps.scan.origin, path: ps.scan.path, title: ps.scan.title };
      }
      const results = runChecks({ data: client.data, externalId: client.externalId, form, documents: await documentObservations(client.id), settings: await getChecks().settings() });
      setCheck(await getChecks().save({ clientId: client.id, results, source }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} onClick={() => void run(true)} disabled={!client}>
          Check this page
        </Button>
        <Button onClick={() => void run(false)} disabled={!client || busy}>
          Profile only
        </Button>
      </div>
      <p className="text-meta text-muted">Reads the values on the page and compares them with the profile. Nothing is changed. This is a consistency check, not an eligibility decision.</p>
      {error && <Notice tone="error">{error}</Notice>}
      {check && (
        <>
          {check.source && <p className="truncate text-meta text-muted">Page: {check.source.origin}{check.source.path}</p>}
          <CheckSummary check={check} />
          <CheckResults check={check} onChange={setCheck} compact />
        </>
      )}
    </div>
  );
}
