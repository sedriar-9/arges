import { useState } from 'react';
import { Card, EmptyState, PageHeader, SelectField, Spinner } from '../components/ui';
import { getRepos } from '../repositories/repos';
import { useAsync } from '../state/useAsync';
import { TaskList } from '../components/TaskList';
import { Link } from './router';

export function Tasks() {
  const [filter, setFilter] = useState<'open' | 'due' | 'done' | 'all'>('open');
  const data = useAsync(async () => {
    const repos = getRepos();
    const [tasks, clients] = await Promise.all([repos.listTasks(), repos.listClients()]);
    return { tasks, clients: new Map(clients.map((c) => [c.id, c])) };
  });
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const tasks = (data.data?.tasks ?? []).filter((t) =>
    filter === 'all' ? true : filter === 'done' ? t.status === 'done' : filter === 'due' ? t.status === 'open' && !!t.dueAt && t.dueAt <= end.toISOString() : t.status === 'open',
  );
  return (
    <>
      <PageHeader title="Tasks" />
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <SelectField label="Show" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="open">Open</option>
          <option value="due">Due today or overdue</option>
          <option value="done">Done</option>
          <option value="all">All</option>
        </SelectField>
      </Card>
      <Card className="p-4">
        {data.loading && !data.data ? (
          <Spinner />
        ) : (
          <>
            <TaskList
              tasks={tasks}
              onChange={data.reload}
              meta={(t) =>
                t.clientId ? (
                  <Link to={`/clients/${t.clientId}`} className="text-primary hover:underline">
                    {data.data?.clients.get(t.clientId)?.data.displayName ?? 'Client'}
                  </Link>
                ) : null
              }
            />
            {!data.data?.tasks.length && <EmptyState title="No tasks yet">Add one above, or from a client or case.</EmptyState>}
          </>
        )}
      </Card>
    </>
  );
}
