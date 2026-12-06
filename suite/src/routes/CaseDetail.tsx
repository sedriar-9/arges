import { ExternalLink, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TaskList } from '../components/TaskList';
import { Button, CASE_STATUS_LABELS, Card, ConfirmDialog, EmptyState, Notice, PageHeader, SelectField, Spinner, TextArea, TextField } from '../components/ui';
import { uuid } from '../lib/encoding';
import type { CaseStatus } from '../repositories/db';
import { getRepos } from '../repositories/repos';
import type { ChecklistItem } from '../schemas/records';
import { useAsync } from '../state/useAsync';
import { Link, navigate } from './router';

export function CaseDetail({ id }: { id: string }) {
  const data = useAsync(async () => {
    const repos = getRepos();
    const kase = await repos.getCase(id);
    const [client, tasks] = await Promise.all([repos.getClient(kase.clientId), repos.listTasks(kase.clientId)]);
    return { kase, client, tasks: tasks.filter((t) => t.caseId === id) };
  }, [id]);
  const [form, setForm] = useState<{ institution: string; title: string; portalUrl: string; reference: string; notes: string; status: CaseStatus; deadline: string } | null>(null);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [newItem, setNewItem] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!data.data) return;
    const k = data.data.kase;
    setForm({ institution: k.data.institution, title: k.data.title ?? '', portalUrl: k.data.portalUrl ?? '', reference: k.data.reference ?? '', notes: k.data.notes ?? '', status: k.status, deadline: k.deadline });
    setChecklist(k.data.checklist);
  }, [data.data]);

  if (data.loading && !data.data) return <Spinner />;
  if (!data.data || !form) return <EmptyState title="Case not found" action={<Button onClick={() => navigate('/clients')}>Back to clients</Button>} />;
  const { kase, client, tasks } = data.data;

  async function save(nextChecklist = checklist) {
    setError(null);
    setSaved(null);
    if (form!.portalUrl && !/^https?:\/\//i.test(form!.portalUrl)) return setError('The portal address must start with https:// or http://');
    try {
      await getRepos().updateCase(kase.id, {
        status: form!.status,
        deadline: form!.deadline,
        data: { institution: form!.institution, title: form!.title || undefined, portalUrl: form!.portalUrl || undefined, reference: form!.reference || undefined, notes: form!.notes || undefined, checklist: nextChecklist },
      });
      setSaved('Saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    }
  }

  function updateChecklist(next: ChecklistItem[]) {
    setChecklist(next);
    void save(next);
  }

  const set = (k: keyof NonNullable<typeof form>, v: string) => setForm({ ...form, [k]: v } as typeof form);

  return (
    <>
      <p className="mb-2 text-meta">
        <Link to="/clients" className="text-primary underline underline-offset-2">
          Clients
        </Link>{' '}
        /{' '}
        <Link to={`/clients/${client.id}`} className="text-primary underline underline-offset-2">
          {client.data.displayName}
        </Link>{' '}
        / Case
      </p>
      <PageHeader
        title={kase.data.institution}
        description={kase.data.title}
        actions={
          <>
            {kase.data.portalUrl && /^https?:\/\//i.test(kase.data.portalUrl) && (
              <a href={kase.data.portalUrl} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-10 items-center gap-2 rounded-control border border-line bg-surface px-4 font-medium hover:bg-surface-2">
                <ExternalLink className="size-4" aria-hidden /> Open portal
              </a>
            )}
            <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="size-4" aria-hidden /> Delete case
            </Button>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <Card className="p-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            className="grid gap-4 md:grid-cols-2"
          >
            <TextField label="Institution" value={form.institution} onChange={(e) => set('institution', e.target.value)} required />
            <TextField label="Title" value={form.title} onChange={(e) => set('title', e.target.value)} />
            <SelectField label="Status" value={form.status} onChange={(e) => set('status', e.target.value)}>
              {Object.entries(CASE_STATUS_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </SelectField>
            <TextField label="Deadline" type="date" value={form.deadline} onChange={(e) => set('deadline', e.target.value)} />
            <TextField label="Portal address" type="url" value={form.portalUrl} onChange={(e) => set('portalUrl', e.target.value)} placeholder="https://" />
            <TextField label="Reference" value={form.reference} onChange={(e) => set('reference', e.target.value)} />
            <TextArea label="Notes" value={form.notes} onChange={(e) => set('notes', e.target.value)} className="md:col-span-2" />
            <div className="flex items-center gap-3 md:col-span-2">
              <Button type="submit" variant="primary" disabled={!form.institution.trim()}>
                Save case
              </Button>
              {saved && <span className="text-success">{saved}</span>}
            </div>
            {error && (
              <div className="md:col-span-2">
                <Notice tone="error">{error}</Notice>
              </div>
            )}
          </form>
        </Card>
        <div className="flex flex-col gap-6">
          <Card className="p-4">
            <h2 className="mb-3 text-section font-semibold">
              Checklist{' '}
              <span className="text-meta font-normal text-muted">
                {checklist.filter((i) => i.done).length}/{checklist.length}
              </span>
            </h2>
            <ul className="flex flex-col gap-1">
              {checklist.map((item) => (
                <li key={item.id} className="flex items-center gap-2">
                  <input type="checkbox" className="size-4" checked={item.done} aria-label={item.label} onChange={() => updateChecklist(checklist.map((i) => (i.id === item.id ? { ...i, done: !i.done } : i)))} />
                  <span className={item.done ? 'flex-1 text-muted line-through' : 'flex-1'}>{item.label}</span>
                  <button type="button" className="cursor-pointer rounded p-1 text-muted hover:text-error" aria-label={`Remove ${item.label}`} onClick={() => updateChecklist(checklist.filter((i) => i.id !== item.id))}>
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newItem.trim()) return;
                updateChecklist([...checklist, { id: uuid(), label: newItem.trim(), done: false }]);
                setNewItem('');
              }}
            >
              <input value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="Add an item" aria-label="New checklist item" className="min-h-10 flex-1 rounded-control border border-line bg-surface px-3" />
              <Button type="submit" aria-label="Add checklist item">
                <Plus className="size-4" aria-hidden />
              </Button>
            </form>
          </Card>
          <Card className="p-4">
            <h2 className="mb-3 text-section font-semibold">Tasks for this case</h2>
            <TaskList tasks={tasks} onChange={data.reload} clientId={client.id} caseId={kase.id} />
          </Card>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this case?"
        danger
        confirmLabel="Delete case"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void getRepos().deleteCase(kase.id).then(() => navigate(`/clients/${client.id}`))}
      >
        <p>The case, its checklist and notes are removed. Its tasks stay with the client.</p>
      </ConfirmDialog>
    </>
  );
}
