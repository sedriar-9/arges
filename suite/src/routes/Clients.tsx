import { Users } from 'lucide-react';
import { Badge, Card, EmptyState, Notice, PageHeader, Spinner, formatDate } from '../components/ui';
import { getRepos } from '../repositories/repos';
import { useAsync } from '../state/useAsync';

/** Phase 0: read-only list so demo data is visible. Full management arrives in Phase 1. */
export function Clients() {
  const data = useAsync(async () => {
    const repos = getRepos();
    const [clients, cases] = await Promise.all([repos.listClients(), repos.listCases()]);
    return clients
      .map((c) => {
        const mine = cases.filter((k) => k.clientId === c.id);
        const next = mine.map((k) => k.deadline).filter(Boolean).sort()[0] ?? '';
        return { ...c, caseCount: mine.length, nextDeadline: next };
      })
      .sort((a, b) => a.externalId.localeCompare(b.externalId));
  });
  return (
    <>
      <PageHeader title="Clients" description="Search, filters, client details and import arrive in Phase 1." />
      <Card className="overflow-hidden">
        {data.loading && !data.data ? (
          <Spinner />
        ) : data.error ? (
          <div className="p-4">
            <Notice tone="error">Clients could not be loaded.</Notice>
          </div>
        ) : !data.data?.length ? (
          <EmptyState icon={Users} title="No clients yet">
            Add demo data from the Overview to try the workspace.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-line bg-surface-2 text-meta text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">ID</th>
                  <th className="px-4 py-2 font-medium">Name</th>
                  <th className="px-4 py-2 font-medium">Cases</th>
                  <th className="px-4 py-2 font-medium">Next deadline</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.data.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2 font-mono text-meta">{c.externalId}</td>
                    <td className="px-4 py-2">
                      {c.data.displayName} {c.source === 'demo' && <Badge tone="neutral">Demo</Badge>}
                    </td>
                    <td className="px-4 py-2">{c.caseCount}</td>
                    <td className="px-4 py-2">{formatDate(c.nextDeadline) || <span className="text-muted">None</span>}</td>
                    <td className="px-4 py-2 capitalize">{c.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

export function Tasks() {
  const data = useAsync(async () => (await getRepos().listTasks()).sort((a, b) => (a.dueAt || '9').localeCompare(b.dueAt || '9')));
  return (
    <>
      <PageHeader title="Tasks" description="Creating and completing tasks arrives in Phase 1." />
      <Card className="overflow-hidden">
        {data.loading && !data.data ? (
          <Spinner />
        ) : !data.data?.length ? (
          <EmptyState title="No tasks">Tasks you create for clients and cases will appear here.</EmptyState>
        ) : (
          <ul>
            {data.data.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-4 border-b border-line px-4 py-3 last:border-0">
                <span>{t.data.title}</span>
                <span className="text-meta text-muted">{formatDate(t.dueAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
