import { Globe, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { deleteTemplate, listTemplates } from '../modules/fill/templates';
import { allowedSites, removeSiteAccess } from '../modules/fill/page';
import { targetLabel, type FieldTemplate } from '../modules/fill/match';
import { useAsync } from '../state/useAsync';
import { Badge, Button, Card, ConfirmDialog, formatDateTime } from './ui';

/** Template manager (spec §4.3): saved site mappings and the sites ARGES may access. */
export function SiteTemplates() {
  const templates = useAsync(() => listTemplates(), []);
  const sites = useAsync(() => allowedSites().catch(() => [] as string[]), []);
  const [del, setDel] = useState<FieldTemplate | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <Card className="mt-6 overflow-hidden">
      <div className="p-4">
        <h2 className="text-section font-semibold">Form templates</h2>
        <p className="text-meta text-muted">
          Fill forms from the side panel: open the form, choose a client, press Scan. Mappings you save with “Teach fields” appear here and work for every client.
          They hold page field names and labels only, never client values.
        </p>
      </div>
      {!templates.data?.length ? (
        <p className="px-4 pb-4 text-muted">No templates yet.</p>
      ) : (
        <ul className="border-t border-line">
          {templates.data.map((t) => (
            <li key={t.id} className="border-b border-line px-4 py-3 last:border-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    <Globe className="mr-1 inline size-4 text-muted" aria-hidden />
                    {t.origin}
                    <span className="text-muted">{t.pathPattern}</span>
                  </p>
                  <p className="text-meta text-muted">
                    {t.mappings.length} fields · version {t.version} · checked {formatDateTime(t.verifiedAt)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button variant="ghost" onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
                    {open === t.id ? 'Hide fields' : 'Show fields'}
                  </Button>
                  <Button variant="ghost" onClick={() => setDel(t)} aria-label={`Delete template for ${t.origin}`}>
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </div>
              {open === t.id && (
                <ul className="mt-2 grid gap-1 text-meta sm:grid-cols-2">
                  {t.mappings.map((m) => (
                    <li key={m.selector} className="flex justify-between gap-2 rounded-control bg-surface-2 px-2 py-1">
                      <span className="truncate" title={m.selector}>
                        {m.label || m.selector}
                      </span>
                      <span className="shrink-0 font-medium">
                        {targetLabel(m.target)}
                        {m.transform ? ` · ${m.transform}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="border-t border-line p-4">
        <h3 className="font-semibold">Sites ARGES may always access</h3>
        {!sites.data?.length ? (
          <p className="text-meta text-muted">None. ARGES only reaches a page after you use its toolbar button there, or allow the site from the side panel.</p>
        ) : (
          <ul className="mt-2 flex flex-wrap gap-2">
            {sites.data.map((o) => (
              <li key={o}>
                <Badge tone="neutral">
                  {o}
                  <button type="button" className="ml-2 cursor-pointer text-error" aria-label={`Remove access to ${o}`} onClick={() => void removeSiteAccess(o).then(sites.reload)}>
                    ×
                  </button>
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={!!del}
        title="Delete this template?"
        confirmLabel="Delete template"
        danger
        onCancel={() => setDel(null)}
        onConfirm={() => {
          if (del) void deleteTemplate(del.id).then(templates.reload);
          setDel(null);
        }}
      >
        {del?.origin}
        {del?.pathPattern}: you will need to teach these fields again.
      </ConfirmDialog>
    </Card>
  );
}
