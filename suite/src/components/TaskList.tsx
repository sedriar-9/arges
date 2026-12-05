import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { getRepos, type Task } from '../repositories/repos';
import { Badge, Button, formatDate } from './ui';

export function isOverdue(t: Task, now = new Date()): boolean {
  if (!t.dueAt || t.status === 'done') return false;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return t.dueAt < start.toISOString();
}

/** Toggle, add and delete tasks. `clientId`/`caseId` attach new tasks. */
export function TaskList({ tasks, onChange, clientId, caseId, showAdd = true, meta }: { tasks: Task[]; onChange: () => void; clientId?: string; caseId?: string; showAdd?: boolean; meta?: (t: Task) => ReactNode }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await getRepos().createTask({ clientId, caseId, data: { title }, dueAt: due ? new Date(`${due}T17:00:00`).toISOString() : '' });
      setTitle('');
      setDue('');
      onChange();
    } finally {
      setBusy(false);
    }
  }

  const sorted = [...tasks].sort((a, b) => (a.status === b.status ? (a.dueAt || '9').localeCompare(b.dueAt || '9') : a.status === 'open' ? -1 : 1));
  return (
    <div className="flex flex-col gap-3">
      {showAdd && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-60 flex-1 flex-col gap-1">
            <span className="font-medium">New task</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?" className="min-h-10 rounded-control border border-line bg-surface px-3" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">Due</span>
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="min-h-10 rounded-control border border-line bg-surface px-3" />
          </label>
          <Button type="submit" busy={busy} disabled={!title.trim()}>
            <Plus className="size-4" aria-hidden /> Add
          </Button>
        </form>
      )}
      {sorted.length === 0 ? (
        <p className="text-muted">No tasks.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-control border border-line">
          {sorted.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-3 py-2">
              <input
                type="checkbox"
                className="size-4"
                checked={t.status === 'done'}
                aria-label={`Mark "${t.data.title}" ${t.status === 'done' ? 'not done' : 'done'}`}
                onChange={() => void getRepos().updateTask(t.id, { status: t.status === 'done' ? 'open' : 'done' }).then(onChange)}
              />
              <span className="flex flex-1 flex-col">
                <span className={t.status === 'done' ? 'text-muted line-through' : ''}>{t.data.title}</span>
                {meta && <span className="text-meta text-muted">{meta(t)}</span>}
              </span>
              {t.dueAt && <span className="text-meta text-muted">{formatDate(t.dueAt)}</span>}
              {isOverdue(t) && <Badge tone="error">Overdue</Badge>}
              <button type="button" aria-label={`Delete "${t.data.title}"`} className="cursor-pointer rounded p-1 text-muted hover:text-error" onClick={() => void getRepos().deleteTask(t.id).then(onChange)}>
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
