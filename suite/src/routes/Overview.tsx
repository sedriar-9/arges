import { Briefcase, CalendarClock, FileScan, FolderOpen, Inbox, Sparkles, Table, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Spinner, formatDate, formatDateTime } from '../components/ui';
import { loadDemoData } from '../fixtures/demo';
import { getDb } from '../repositories/db';
import { recentActivity } from '../repositories/activity';
import { getRepos } from '../repositories/repos';
import { useAsync } from '../state/useAsync';
import { navigate } from './router';
import { readSelection } from '../state/selection';
import { inboxSummary } from '../modules/relay/connector';

function StatCard({ label, value, icon: Icon, note }: { label: string; value: string; icon: React.ComponentType<{ className?: string }>; note?: string }) {
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-center justify-between text-muted">
        <span className="text-body">{label}</span>
        <Icon className="size-4" aria-hidden />
      </div>
      <span className="text-title font-semibold">{value}</span>
      {note && <span className="text-meta text-muted">{note}</span>}
    </Card>
  );
}

async function openCurrentCase() {
  const sel = await readSelection();
  if (sel.caseId) navigate(`/cases/${sel.caseId}`);
  else if (sel.clientId) navigate(`/clients/${sel.clientId}`);
  else navigate('/clients');
}

const ACTION_LABELS: Record<string, string> = {
  'clients.create': 'Client added',
  'clients.update': 'Client updated',
  'clients.delete': 'Client deleted',
  'cases.create': 'Case added',
  'tasks.create': 'Task added',
  'tasks.update': 'Task updated',
  'tasks.complete': 'Task completed',
  'tasks.delete': 'Task deleted',
  'cases.update': 'Case updated',
  'cases.delete': 'Case deleted',
  'sheetflow.import': 'Spreadsheet imported',
  'backup.export': 'Backup exported',
  'backup.restore': 'Backup restored',
  'relay.import': 'Email saved',
  'relay.link': 'Email linked to client',
  'relay.unlink': 'Email unlinked',
  'relay.delete': 'Email deleted',
  'relay.connect': 'Relay connected',
  'relay.disconnect': 'Relay disconnected',
};

export function Overview() {
  const counts = useAsync(() => getRepos().overviewCounts());
  const activity = useAsync(() => recentActivity(getDb(), 10));
  const inbox = useAsync(() => inboxSummary());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function addDemo() {
    setLoading(true);
    setError(null);
    try {
      await loadDemoData();
      counts.reload();
      activity.reload();
    } catch {
      setError('Demo data could not be added.');
    } finally {
      setLoading(false);
    }
  }

  const c = counts.data;
  const empty = c && c.activeClients === 0 && c.openCases === 0;

  return (
    <>
      <PageHeader title="Overview" description="Your agency workspace on this computer." />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Active clients" value={c ? String(c.activeClients) : '–'} icon={Users} />
        <StatCard label="Open cases" value={c ? String(c.openCases) : '–'} icon={Briefcase} />
        <StatCard label="Tasks due today" value={c ? String(c.tasksDue) : '–'} icon={CalendarClock} note="Includes overdue" />
        {/* Never a misleading zero: the count shows only while Relay is connected and synced. */}
        <StatCard
          label="Relay inbox"
          value={!inbox.data ? '–' : inbox.data.unread !== null ? `${inbox.data.unread} unread` : inbox.data.state === 'signed-out' ? 'Sign in again' : inbox.data.state === 'connected' ? 'Not synced yet' : 'Not connected'}
          icon={Inbox}
          note={inbox.data?.lastSyncAt ? `Synced ${formatDateTime(inbox.data.lastSyncAt)}` : inbox.data?.state === 'disconnected' ? 'Optional. Connect it on the Relay page' : undefined}
        />
      </div>

      <Card className="mt-6 p-4">
        <h2 className="mb-3 text-section font-semibold">Quick actions</h2>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => navigate('/clients?new=1')}>
            <UserPlus className="size-4" aria-hidden /> New client
          </Button>
          <Button onClick={() => navigate('/sheetflow')}>
            <Table className="size-4" aria-hidden /> Import Excel
          </Button>
          <Button onClick={() => navigate('/documents')}>
            <FileScan className="size-4" aria-hidden /> Prepare documents
          </Button>
          <Button onClick={() => void openCurrentCase()}>
            <FolderOpen className="size-4" aria-hidden /> Open current case
          </Button>
        </div>
      </Card>

      {empty && (
        <Card className="mt-6">
          <EmptyState
            icon={Sparkles}
            title="No clients yet"
            action={
              <Button variant="primary" busy={loading} onClick={() => void addDemo()}>
                Add demo data
              </Button>
            }
          >
            Add a client, import a spreadsheet with SheetFlow, or add three synthetic demo clients to explore the workspace. Demo clients
            are clearly labelled and can be removed in Local storage &amp; backup.
          </EmptyState>
          {error && (
            <div className="px-6 pb-6">
              <Notice tone="error">{error}</Notice>
            </div>
          )}
        </Card>
      )}

      <Card className="mt-6 overflow-hidden">
        <h2 className="p-4 text-section font-semibold">Recent activity</h2>
        {activity.loading && !activity.data ? (
          <Spinner />
        ) : !activity.data?.length ? (
          <p className="px-4 pb-4 text-muted">Nothing has happened yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-y border-line bg-surface-2 text-meta text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Time</th>
                  <th className="px-4 py-2 font-medium">Module</th>
                  <th className="px-4 py-2 font-medium">Action</th>
                  <th className="px-4 py-2 font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {activity.data.map((a) => (
                  <tr key={a.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2 whitespace-nowrap text-muted">{formatDateTime(a.timestamp)}</td>
                    <td className="px-4 py-2 capitalize">{a.module}</td>
                    <td className="px-4 py-2">{ACTION_LABELS[`${a.module}.${a.action}`] ?? a.action}</td>
                    <td className="px-4 py-2">
                      <Badge tone={a.outcome === 'ok' ? 'success' : a.outcome === 'error' ? 'error' : 'neutral'}>{a.outcome === 'ok' ? 'Done' : a.outcome === 'error' ? 'Failed' : 'Cancelled'}</Badge>
                    </td>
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

export function OverviewRail() {
  const tasks = useAsync(async () => {
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    const all = await getRepos().listTasks();
    return all.filter((t) => t.status === 'open' && t.dueAt && t.dueAt <= end.toISOString()).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  });
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-section font-semibold">Today</h2>
      {tasks.loading && !tasks.data ? (
        <Spinner />
      ) : !tasks.data?.length ? (
        <p className="text-muted">No tasks due.</p>
      ) : (
        <>
          <p className="text-muted">
            {tasks.data.length} due {tasks.data.length === 1 ? 'task' : 'tasks'}
          </p>
          <ul className="flex flex-col gap-2">
            {tasks.data.map((t) => {
              const overdue = t.dueAt < new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
              return (
                <li key={t.id} className="rounded-control border border-line p-3">
                  <p className="font-medium">{t.data.title}</p>
                  <p className="mt-1 flex items-center gap-2 text-meta text-muted">
                    {formatDate(t.dueAt)}
                    {overdue && <Badge tone="error">Overdue</Badge>}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
