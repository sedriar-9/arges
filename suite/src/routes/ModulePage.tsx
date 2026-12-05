import { Construction } from 'lucide-react';
import { Badge, Card, EmptyState, PageHeader } from '../components/ui';
import type { ModuleInfo } from '../modules/registry';

/** Placeholder for modules that arrive in later phases. Keeps navigation and states consistent. */
export function ModulePage({ module: m }: { module: ModuleInfo }) {
  const Icon = m.icon;
  return (
    <>
      <PageHeader
        title={m.name}
        description={m.purpose}
        actions={<Badge tone="neutral">Arrives in Phase {m.phase}</Badge>}
      />
      <Card>
        <EmptyState icon={Icon} title={`${m.name} is not available yet`}>
          <p>
            This tool is part of the plan and its page is reserved here so navigation, client selection and design stay the same when it
            arrives.
          </p>
          <p className="mt-3 flex items-center justify-center gap-2 text-meta">
            <Construction className="size-4" aria-hidden />
            {m.limits}
          </p>
        </EmptyState>
      </Card>
    </>
  );
}
