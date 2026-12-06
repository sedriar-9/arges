import { Archive, ArchiveRestore, Briefcase, Crosshair, FileScan, Mail, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ClientForm } from '../components/ClientForm';
import { TaskList } from '../components/TaskList';
import { Badge, Button, CASE_STATUS_LABELS, Card, ConfirmDialog, EmptyState, Modal, Notice, PageHeader, Spinner, Tabs, TextField, formatDate, formatDateTime } from '../components/ui';
import { CANONICAL_FIELDS } from '../schemas/records';
import { getDb } from '../repositories/db';
import { getRepos } from '../repositories/repos';
import { useAsync } from '../state/useAsync';
import { useSelection } from '../state/selection';
import { Link, navigate } from './router';
import { getMailItems } from '../modules/relay/mail';
import { gmailLink } from '../modules/relay/gmail';

type Tab = 'overview' | 'cases' | 'documents' | 'data' | 'communications' | 'tasks' | 'activity';
const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'cases', label: 'Cases' },
  { id: 'documents', label: 'Documents' },
  { id: 'data', label: 'Data' },
  { id: 'communications', label: 'Communications' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'activity', label: 'Activity' },
];

export function ClientDetail({ id }: { id: string }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [sel, setSel] = useSelection();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<Record<string, number> | null>(null);
  const [busy, setBusy] = useState(false);
  const data = useAsync(async () => {
    const repos = getRepos();
    const [client, cases, tasks] = await Promise.all([repos.getClient(id), repos.listCases(id), repos.listTasks(id)]);
    return { client, cases, tasks };
  }, [id]);

  if (data.loading && !data.data) return <Spinner />;
  if (!data.data) return <EmptyState title="Client not found" action={<Button onClick={() => navigate('/clients')}>Back to clients</Button>} />;
  const { client, cases, tasks } = data.data;
  const current = sel.clientId === client.id;

  return (
    <>
      <p className="mb-2 text-meta">
        <Link to="/clients" className="text-primary underline underline-offset-2">
          Clients
        </Link>{' '}
        / {client.externalId}
      </p>
      <PageHeader
        title={client.data.displayName}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{client.externalId}</span>
            <Badge tone={client.status === 'active' ? 'success' : 'neutral'}>{client.status}</Badge>
            {client.source === 'demo' && <Badge tone="neutral">Demo</Badge>}
            {current && <Badge tone="info">Current client</Badge>}
          </span>
        }
        actions={
          <>
            <Button variant={current ? 'secondary' : 'primary'} onClick={() => void setSel(current ? null : client.id)}>
              <Crosshair className="size-4" aria-hidden /> {current ? 'Clear current client' : 'Set as current client'}
            </Button>
            <Button
              onClick={() =>
                void getRepos()
                  .updateClient(client.id, { status: client.status === 'archived' ? 'active' : 'archived' })
                  .then(data.reload)
              }
            >
              {client.status === 'archived' ? <ArchiveRestore className="size-4" aria-hidden /> : <Archive className="size-4" aria-hidden />}
              {client.status === 'archived' ? 'Unarchive' : 'Archive'}
            </Button>
            <Button variant="ghost" onClick={() => void getRepos().previewClientDeletion(client.id).then(setDeleting)}>
              <Trash2 className="size-4" aria-hidden /> Delete
            </Button>
          </>
        }
      />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="Client sections" />
      <div className="mt-6" role="tabpanel">
        {tab === 'overview' && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-4">
              <h2 className="mb-3 text-section font-semibold">Details</h2>
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2">
                {CANONICAL_FIELDS.filter((f) => client.data[f.key] && f.kind !== 'secret').map((f) => (
                  <div key={f.key} className="contents">
                    <dt className="text-muted">{f.label}</dt>
                    <dd>{f.kind === 'date' ? formatDate(client.data[f.key]!) : client.data[f.key]}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card className="p-4">
              <h2 className="mb-3 text-section font-semibold">Open cases</h2>
              {cases.filter((c) => c.status !== 'closed').length === 0 ? (
                <p className="text-muted">No open cases.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {cases
                    .filter((c) => c.status !== 'closed')
                    .map((c) => (
                      <li key={c.id}>
                        <Link to={`/cases/${c.id}`} className="font-medium text-primary hover:underline">
                          {c.data.institution}
                        </Link>{' '}
                        <span className="text-meta text-muted">
                          {CASE_STATUS_LABELS[c.status]}
                          {c.deadline && ` · due ${formatDate(c.deadline)}`}
                        </span>
                      </li>
                    ))}
                </ul>
              )}
              <h2 className="mt-4 mb-2 text-section font-semibold">Open tasks</h2>
              <p className="text-muted">{tasks.filter((t) => t.status === 'open').length} open</p>
            </Card>
          </div>
        )}
        {tab === 'cases' && <CasesTab clientId={client.id} cases={cases} onChange={data.reload} />}
        {tab === 'documents' && (
          <Card>
            <EmptyState
              icon={FileScan}
              title="Documents"
              action={
                <Button
                  variant="primary"
                  onClick={() => {
                    void setSel(client.id).then(() => navigate('/documents'));
                  }}
                >
                  Open in DocReady
                </Button>
              }
            >
              This client's files are kept encrypted in DocReady, where you can check them against a checklist, fix them and export them.
            </EmptyState>
          </Card>
        )}
        {tab === 'data' && (
          <Card className="p-6">
            {editing ? (
              <ClientForm
                initial={client.data}
                showExternalId={false}
                submitLabel="Save changes"
                onCancel={() => setEditing(false)}
                onSubmit={async (_x, d) => {
                  await getRepos().updateClient(client.id, { data: d });
                  setEditing(false);
                  data.reload();
                }}
              />
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex justify-between">
                  <h2 className="text-section font-semibold">Client data</h2>
                  <Button onClick={() => setEditing(true)}>Edit</Button>
                </div>
                <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
                  {CANONICAL_FIELDS.map((f) => (
                    <div key={f.key} className="contents">
                      <dt className="text-muted">{f.label}</dt>
                      <dd>{client.data[f.key] ? (f.kind === 'secret' ? '•••• (see SmartCopy to reveal)' : f.kind === 'date' ? formatDate(client.data[f.key]!) : client.data[f.key]) : <span className="text-muted">–</span>}</dd>
                    </div>
                  ))}
                  {client.data.custom?.map((c) => (
                    <div key={c.key} className="contents">
                      <dt className="text-muted">{c.label}</dt>
                      <dd>{c.type === 'date' ? formatDate(c.value) : c.value}</dd>
                    </div>
                  ))}
                </dl>
                {client.data.originals && Object.keys(client.data.originals).length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-meta text-muted">Original imported values ({Object.keys(client.data.originals).length})</summary>
                    <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-meta">
                      {Object.entries(client.data.originals).map(([k, v]) => (
                        <div key={k} className="contents">
                          <dt className="text-muted">{CANONICAL_FIELDS.find((f) => f.key === k)?.label ?? k}</dt>
                          <dd className="font-mono whitespace-pre-wrap">{k === 'passportNumber' ? '••••' : v}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
                {client.data.notes && (
                  <div>
                    <h3 className="font-medium">Notes</h3>
                    <p className="whitespace-pre-wrap">{client.data.notes}</p>
                  </div>
                )}
              </div>
            )}
          </Card>
        )}
        {tab === 'communications' && (
          <ClientMail clientId={client.id} />
        )}
        {tab === 'tasks' && (
          <Card className="p-4">
            <TaskList tasks={tasks} onChange={data.reload} clientId={client.id} />
          </Card>
        )}
        {tab === 'activity' && <ActivityTab ids={[client.id, ...cases.map((c) => c.id), ...tasks.map((t) => t.id)]} />}
      </div>

      <ConfirmDialog
        open={!!deleting}
        title={`Delete ${client.data.displayName}?`}
        danger
        busy={busy}
        confirmLabel="Delete client"
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          setBusy(true);
          void getRepos()
            .deleteClient(client.id)
            .then(async () => {
              if (current) await setSel(null);
              navigate('/clients');
            })
            .finally(() => setBusy(false));
        }}
      >
        <p>This permanently removes the client and everything linked to them:</p>
        <ul className="list-disc pl-5">
          {Object.entries(deleting ?? {})
            .filter(([, n]) => n > 0)
            .map(([k, n]) => (
              <li key={k}>
                {n} {k}
              </li>
            ))}
          {Object.values(deleting ?? {}).every((n) => n === 0) && <li>No linked records.</li>}
        </ul>
        <p>Exports and backups made earlier still contain this client. Consider archiving instead.</p>
      </ConfirmDialog>
    </>
  );
}

function CasesTab({ clientId, cases, onChange }: { clientId: string; cases: Awaited<ReturnType<ReturnType<typeof getRepos>['listCases']>>; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [institution, setInstitution] = useState('');
  const [title, setTitle] = useState('');
  const [deadline, setDeadline] = useState('');
  const [portalUrl, setPortalUrl] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (portalUrl && !/^https?:\/\//i.test(portalUrl)) return setError('The portal address must start with https:// or http://');
    try {
      const c = await getRepos().createCase({ clientId, data: { institution, title: title || undefined, portalUrl: portalUrl || undefined, checklist: [] }, deadline });
      setOpen(false);
      navigate(`/cases/${c.id}`);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the case.');
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between p-4">
        <h2 className="text-section font-semibold">Cases</h2>
        <Button onClick={() => setOpen(true)}>
          <Plus className="size-4" aria-hidden /> New case
        </Button>
      </div>
      {cases.length === 0 ? (
        <EmptyState icon={Briefcase} title="No cases">
          A case is one application: an institution, its portal, deadline and checklist.
        </EmptyState>
      ) : (
        <table className="w-full text-left">
          <thead className="border-y border-line bg-surface-2 text-meta text-muted">
            <tr>
              <th className="px-4 py-2 font-medium">Institution</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Deadline</th>
              <th className="px-4 py-2 font-medium">Checklist</th>
            </tr>
          </thead>
          <tbody>
            {cases.map((c) => (
              <tr key={c.id} className="border-b border-line last:border-0">
                <td className="px-4 py-2">
                  <Link to={`/cases/${c.id}`} className="font-medium text-primary hover:underline">
                    {c.data.institution}
                  </Link>
                  {c.data.title && <span className="block text-meta text-muted">{c.data.title}</span>}
                </td>
                <td className="px-4 py-2">{CASE_STATUS_LABELS[c.status]}</td>
                <td className="px-4 py-2">{formatDate(c.deadline) || <span className="text-muted">None</span>}</td>
                <td className="px-4 py-2">
                  {c.data.checklist.filter((i) => i.done).length}/{c.data.checklist.length}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Modal open={open} title="New case" onClose={() => setOpen(false)}>
        <form onSubmit={create} className="flex flex-col gap-4">
          <TextField label="Institution" value={institution} onChange={(e) => setInstitution(e.target.value)} required />
          <TextField label="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} hint="e.g. MSc Data Science, September intake" />
          <TextField label="Portal address (optional)" type="url" value={portalUrl} onChange={(e) => setPortalUrl(e.target.value)} placeholder="https://" />
          <TextField label="Deadline (optional)" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!institution.trim()}>
              Create case
            </Button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

const ACTION_TEXT: Record<string, string> = { create: 'Created', update: 'Updated', delete: 'Deleted', complete: 'Completed', import: 'Imported' };

function ActivityTab({ ids }: { ids: string[] }) {
  const data = useAsync(() => getDb().activity.where('entityId').anyOf(ids).reverse().sortBy('timestamp'), [ids.join(',')]);
  if (data.loading && !data.data) return <Spinner />;
  if (!data.data?.length) return <p className="text-muted">No activity recorded.</p>;
  return (
    <Card className="overflow-hidden">
      <table className="w-full text-left">
        <thead className="border-b border-line bg-surface-2 text-meta text-muted">
          <tr>
            <th className="px-4 py-2 font-medium">Time</th>
            <th className="px-4 py-2 font-medium">What</th>
          </tr>
        </thead>
        <tbody>
          {data.data.map((a) => (
            <tr key={a.id} className="border-b border-line last:border-0">
              <td className="px-4 py-2 whitespace-nowrap text-muted">{formatDateTime(a.timestamp)}</td>
              <td className="px-4 py-2">
                {ACTION_TEXT[a.action] ?? a.action} {a.module === 'clients' ? 'client' : a.module === 'cases' ? 'case' : a.module === 'tasks' ? 'task' : a.module}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/** Emails linked to this client (Relay, spec §4.1). */
function ClientMail({ clientId }: { clientId: string }) {
  const mail = useAsync(() => getMailItems().listForClient(clientId), [clientId]);
  if (!mail.data) return <Spinner label="Loading email" />;
  if (!mail.data.length)
    return (
      <Card>
        <EmptyState icon={Mail} title="No linked email" action={<Button onClick={() => navigate('/relay')}>Open Relay</Button>}>
          Save an email from Gmail with the side panel, or connect Relay, then link it to this client. Drafts are written in ReplyFlow.
        </EmptyState>
      </Card>
    );
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-body" aria-label="Linked email">
        <thead>
          <tr className="border-b border-line text-left text-meta text-muted">
            <th className="p-3">Date</th>
            <th className="p-3">From</th>
            <th className="p-3">Subject</th>
            <th className="p-3">Mailbox</th>
            <th className="p-3"><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody>
          {mail.data.map((m) => {
            const href = gmailLink(m.accountEmail, m.messageId);
            return (
              <tr key={m.id} className="border-b border-line align-top">
                <td className="p-3 whitespace-nowrap">{formatDateTime(m.date || m.importedAt)}</td>
                <td className="p-3">{m.fromName || m.fromEmail || '—'}</td>
                <td className="p-3">{m.subject || '(no subject)'}</td>
                <td className="p-3 text-meta">{m.accountEmail}</td>
                <td className="p-3 text-right">
                  {href && (
                    <a className="underline" href={href} target="_blank" rel="noopener noreferrer">
                      Open in Gmail
                    </a>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
