import { ArrowDown, ArrowUp, Download, Upload, UserPlus, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ClientForm } from '../components/ClientForm';
import { matchesClient } from '../components/ClientPicker';
import { Badge, Button, Card, EmptyState, Modal, Notice, PageHeader, SelectField, Spinner, formatDate, formatDateTime } from '../components/ui';
import type { ClientStatus } from '../repositories/db';
import { getRepos } from '../repositories/repos';
import { useAsync } from '../state/useAsync';
import { Link, navigate } from './router';

type SortKey = 'externalId' | 'name' | 'caseCount' | 'nextDeadline' | 'updatedAt';

export function Clients() {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<ClientStatus | 'all'>('active');
  const [program, setProgram] = useState('');
  const [country, setCountry] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const [adding, setAdding] = useState(() => window.location.hash.includes('new=1'));
  const [exportOpen, setExportOpen] = useState(false);

  const data = useAsync(async () => {
    const repos = getRepos();
    const [clients, cases] = await Promise.all([repos.listClients(), repos.listCases()]);
    return clients.map((c) => {
      const mine = cases.filter((k) => k.clientId === c.id && k.status !== 'closed');
      const next = mine.map((k) => k.deadline).filter(Boolean).sort()[0] ?? '';
      return { ...c, caseCount: cases.filter((k) => k.clientId === c.id).length, nextDeadline: next };
    });
  });

  const programs = useMemo(() => [...new Set((data.data ?? []).map((c) => c.data.program).filter(Boolean))].sort() as string[], [data.data]);
  const countries = useMemo(() => [...new Set((data.data ?? []).map((c) => c.data.country).filter(Boolean))].sort() as string[], [data.data]);

  const rows = useMemo(() => {
    const list = (data.data ?? []).filter(
      (c) => (status === 'all' || c.status === status) && (!program || c.data.program === program) && (!country || c.data.country === country) && matchesClient(c, query),
    );
    const val = (c: (typeof list)[number]): string | number =>
      sort.key === 'name' ? c.data.displayName.toLowerCase() : sort.key === 'caseCount' ? c.caseCount : sort.key === 'nextDeadline' ? c.nextDeadline || '9999' : c[sort.key];
    return list.sort((a, b) => (val(a) < val(b) ? -sort.dir : val(a) > val(b) ? sort.dir : 0));
  }, [data.data, status, program, country, query, sort]);

  const header = (key: SortKey, label: string) => (
    <th className="px-4 py-2 font-medium" aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="inline-flex cursor-pointer items-center gap-1 hover:text-ink" onClick={() => setSort({ key, dir: sort.key === key ? (-sort.dir as 1 | -1) : 1 })}>
        {label}
        {sort.key === key && (sort.dir === 1 ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
      </button>
    </th>
  );

  return (
    <>
      <PageHeader
        title="Clients"
        actions={
          <>
            <Button onClick={() => setExportOpen(true)}>
              <Download className="size-4" aria-hidden /> Export
            </Button>
            <Button onClick={() => navigate('/sheetflow')}>
              <Upload className="size-4" aria-hidden /> Import
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              <UserPlus className="size-4" aria-hidden /> New client
            </Button>
          </>
        }
      />
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <label className="flex min-w-60 flex-1 flex-col gap-1">
          <span className="font-medium">Search</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, ID, email, phone, passport…" className="min-h-10 rounded-control border border-line bg-surface px-3" />
        </label>
        <SelectField label="Status" value={status} onChange={(e) => setStatus(e.target.value as ClientStatus | 'all')}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </SelectField>
        <SelectField label="Program" value={program} onChange={(e) => setProgram(e.target.value)}>
          <option value="">All programs</option>
          {programs.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </SelectField>
        <SelectField label="Country" value={country} onChange={(e) => setCountry(e.target.value)}>
          <option value="">All countries</option>
          {countries.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </SelectField>
      </Card>
      <Card className="overflow-hidden">
        {data.loading && !data.data ? (
          <Spinner />
        ) : data.error ? (
          <div className="p-4">
            <Notice tone="error">Clients could not be loaded.</Notice>
          </div>
        ) : !data.data?.length ? (
          <EmptyState icon={Users} title="No clients yet" action={<Button variant="primary" onClick={() => setAdding(true)}>New client</Button>}>
            Add a client, import a spreadsheet with SheetFlow, or add demo data from the Overview.
          </EmptyState>
        ) : !rows.length ? (
          <p className="p-4 text-muted">No clients match these filters.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-line bg-surface-2 text-meta text-muted">
                <tr>
                  {header('externalId', 'ID')}
                  {header('name', 'Name')}
                  {header('caseCount', 'Cases')}
                  {header('nextDeadline', 'Next deadline')}
                  {header('updatedAt', 'Last activity')}
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-0 hover:bg-surface-2">
                    <td className="px-4 py-2 font-mono text-meta">{c.externalId}</td>
                    <td className="px-4 py-2">
                      <Link to={`/clients/${c.id}`} className="font-medium text-primary hover:underline">
                        {c.data.displayName}
                      </Link>{' '}
                      {c.source === 'demo' && <Badge tone="neutral">Demo</Badge>} {c.status !== 'active' && <Badge tone="neutral">{c.status}</Badge>}
                    </td>
                    <td className="px-4 py-2">{c.caseCount}</td>
                    <td className="px-4 py-2">{formatDate(c.nextDeadline) || <span className="text-muted">None</span>}</td>
                    <td className="px-4 py-2 text-muted">{formatDateTime(c.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-2 text-meta text-muted">{rows.length} shown. Search runs on this computer over decrypted records while the vault is unlocked.</p>

      <Modal open={adding} title="New client" onClose={() => setAdding(false)} wide>
        <ClientForm
          showExternalId
          submitLabel="Create client"
          onCancel={() => setAdding(false)}
          onSubmit={async (externalId, d) => {
            const c = await getRepos().createClient({ externalId, data: d });
            setAdding(false);
            navigate(`/clients/${c.id}`);
          }}
        />
      </Modal>
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} clientIds={rows.map((r) => r.id)} />
    </>
  );
}

function csvEscape(v: string): string {
  return /[",\n\r]/.test(v) || /^[=+\-@]/.test(v) ? `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"` : v;
}

function ExportDialog({ open, onClose, clientIds }: { open: boolean; onClose: () => void; clientIds: string[] }) {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const repos = getRepos();
      const all = await repos.listClients();
      const chosen = all.filter((c) => clientIds.includes(c.id));
      const cols = ['externalId', 'displayName', 'fullName', 'givenName', 'familyName', 'birthDate', 'nationality', 'passportNumber', 'passportExpiry', 'email', 'phone', 'address', 'education', 'program', 'country', 'status'] as const;
      const lines = [cols.join(',')];
      for (const c of chosen) {
        lines.push(cols.map((k) => csvEscape(k === 'externalId' ? c.externalId : k === 'status' ? c.status : (c.data[k] ?? ''))).join(','));
      }
      const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `arges-clients-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      onClose();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} title="Export clients to CSV" onClose={onClose}>
      <Notice tone="warning" title="This file is not encrypted">
        The CSV will contain personal data, including passport numbers, in plain text. Once saved or shared it cannot be recalled. Use an
        encrypted backup to move data between computers.
      </Notice>
      <p>{clientIds.length} clients (the ones currently shown) will be exported.</p>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!clientIds.length} onClick={() => void run()}>
          Export CSV
        </Button>
      </div>
    </Modal>
  );
}
