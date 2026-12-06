import { Archive, ArchiveRestore, ArrowDown, ArrowUp, ExternalLink, PanelsTopLeft, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { errorText } from '../components/FillPanel';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Notice, PageHeader, SelectField, Spinner, TextArea, TextField, cx, formatDateTime } from '../components/ui';
import { cleanLink, guessCategory, LARGE_BATCH, LINK_CATEGORIES, type LinkCategory } from '../modules/deskflow/links';
import { chromeTabsApi, hasTabsAccess, listOpenTabs, openLinkIds, requestTabsAccess, restoreWorkspace, type OpenTab } from '../modules/deskflow/tabs';
import { getWorkspaces, type Workspace } from '../modules/deskflow/workspaces';
import { getRepos, type Case, type Client } from '../repositories/repos';
import { useSelection } from '../state/selection';

/** DeskFlow (spec §4.7): saved links per client, reopened as one Chrome tab group. */
export function DeskFlow() {
  const [sel] = useSelection();
  const [clients, setClients] = useState<Client[] | null>(null);
  const [cases, setCases] = useState<Case[]>([]);
  const [items, setItems] = useState<Workspace[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [onlyClient, setOnlyClient] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  async function reload(select?: string) {
    const [cs, ks, ws] = await Promise.all([getRepos().listClients(), getRepos().listCases(), getWorkspaces().list({ includeArchived: true })]);
    setClients(cs);
    setCases(ks);
    setItems(ws);
    if (select) setSelectedId(select);
  }
  useEffect(() => {
    void reload();
  }, []);

  const clientOf = (id: string) => clients?.find((c) => c.id === id);
  const caseOf = (id: string) => cases.find((c) => c.id === id);
  const shown = (items ?? []).filter((w) => (showArchived || !w.archived) && (!onlyClient || !sel.clientId || w.clientId === sel.clientId));
  const selected = items?.find((w) => w.id === selectedId) ?? null;

  return (
    <>
      <PageHeader
        title="DeskFlow"
        description="Save each client's portal, institution and mail tabs, then reopen them as one tab group. Restores links, not logins or form contents."
        actions={
          <Button variant="primary" onClick={() => setCreating(true)} disabled={!clients?.length}>
            <Plus className="size-4" aria-hidden /> New workspace
          </Button>
        }
      />
      {!items || !clients ? (
        <Spinner label="Loading workspaces" />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-4 text-body">
              {sel.clientId && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={onlyClient} onChange={(e) => setOnlyClient(e.target.checked)} /> Current client only
                </label>
              )}
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
              </label>
            </div>
            {shown.length === 0 ? (
              <EmptyState icon={PanelsTopLeft} title="No workspaces yet" action={<Button onClick={() => setCreating(true)}>New workspace</Button>}>
                A workspace keeps one client's portal and reference links so you can reopen them together.
              </EmptyState>
            ) : (
              <ul aria-label="Workspaces" className="grid gap-3 md:grid-cols-2">
                {shown.map((w) => {
                  const c = clientOf(w.clientId);
                  return (
                    <li key={w.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(w.id)}
                        aria-current={w.id === selectedId || undefined}
                        className={cx('flex w-full cursor-pointer flex-col gap-1 rounded-card border bg-surface p-4 text-left hover:border-primary', w.id === selectedId ? 'border-primary ring-2 ring-primary/20' : 'border-line')}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{w.name}</span>
                          {w.archived && <Badge tone="neutral">Archived</Badge>}
                        </span>
                        <span className="text-meta text-muted">
                          {c ? `${c.externalId} · ${c.data.displayName}` : 'Unknown client'}
                          {w.caseId && caseOf(w.caseId) ? ` · ${caseOf(w.caseId)!.data.institution}` : ''}
                        </span>
                        <span className="text-meta text-muted">
                          {w.links.length} {w.links.length === 1 ? 'link' : 'links'} · {w.lastOpenedAt ? `opened ${formatDateTime(w.lastOpenedAt)}` : 'never opened'}
                        </span>
                        {w.statusNote && <span className="text-meta">{w.statusNote}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {selected ? (
            <WorkspaceDetail key={selected.id} ws={selected} client={clientOf(selected.clientId)} cases={cases.filter((c) => c.clientId === selected.clientId)} onChange={(id) => void reload(id)} onDeleted={() => { setSelectedId(null); void reload(); }} />
          ) : (
            <Card className="p-6 text-muted">Choose a workspace to see its links.</Card>
          )}
        </div>
      )}
      {creating && clients && (
        <NewWorkspace
          clients={clients}
          cases={cases}
          defaultClientId={sel.clientId}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            void reload(id);
          }}
        />
      )}
    </>
  );
}

function NewWorkspace({ clients, cases, defaultClientId, onClose, onCreated }: { clients: Client[]; cases: Case[]; defaultClientId: string | null; onClose: () => void; onCreated: (id: string) => void }) {
  const [clientId, setClientId] = useState(defaultClientId ?? clients[0]?.id ?? '');
  const [caseId, setCaseId] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const clientCases = cases.filter((c) => c.clientId === clientId);
  const kase = clientCases.find((c) => c.id === caseId);
  const suggested = kase ? kase.data.institution : 'Main';

  async function create() {
    setError(null);
    try {
      const links = kase?.data.portalUrl ? [{ url: kase.data.portalUrl, title: `${kase.data.institution} portal`, category: 'portal' as const }] : [];
      const ws = await getWorkspaces().create({ clientId, caseId, name: name.trim() || suggested, links });
      onCreated(ws.id);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Modal open title="New workspace" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <SelectField label="Client" value={clientId} onChange={(e) => { setClientId(e.target.value); setCaseId(''); }}>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.externalId} · {c.data.displayName}
            </option>
          ))}
        </SelectField>
        <SelectField label="Case (optional)" value={caseId} onChange={(e) => setCaseId(e.target.value)}>
          <option value="">No case</option>
          {clientCases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.data.institution}
            </option>
          ))}
        </SelectField>
        <TextField label="Workspace name" placeholder={suggested} value={name} onChange={(e) => setName(e.target.value)} />
        {kase?.data.portalUrl && <p className="text-meta text-muted">The case's portal address is added as the first link.</p>}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void create()} disabled={!clientId}>
            Create workspace
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function WorkspaceDetail({ ws, client, cases, onChange, onDeleted }: { ws: Workspace; client?: Client; cases: Case[]; onChange: (id: string) => void; onDeleted: () => void }) {
  // Links are ticked by default; this holds the ones the user unticked, so new links start ticked.
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ tone: 'success' | 'warning' | 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmBatch, setConfirmBatch] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newUrl, setNewUrl] = useState('');
  const [notes, setNotes] = useState(ws.notes);
  const [statusNote, setStatusNote] = useState(ws.statusNote);
  const [name, setName] = useState(ws.name);
  const api = useMemo(() => chromeTabsApi(), []);

  useEffect(() => {
    void openLinkIds(api, ws.id).then(setOpen, () => setOpen(new Set()));
  }, [api, ws]);

  const wsRepo = getWorkspaces();
  const run = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      await fn();
      onChange(ws.id);
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    }
  };

  const selectedLinks = ws.links.filter((l) => !excluded.has(l.id));

  async function restore() {
    setConfirmBatch(false);
    setBusy(true);
    setMsg(null);
    try {
      const r = await restoreWorkspace(api, ws, client?.externalId ?? 'Client', selectedLinks.map((l) => l.id));
      await wsRepo.markOpened(ws.id);
      setMsg({ tone: 'success', text: r.opened ? `Opened ${r.opened} ${r.opened === 1 ? 'tab' : 'tabs'} in the “${ws.name}” group${r.alreadyOpen ? `; ${r.alreadyOpen} already open` : ''}. Other tabs were not touched.` : 'All chosen links are already open in this workspace’s group.' });
      setOpen(await openLinkIds(api, ws.id));
      onChange(ws.id);
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-4 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-section font-semibold">{ws.name}</h2>
          <p className="text-meta text-muted">{client ? `${client.externalId} · ${client.data.displayName}` : 'Unknown client'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" busy={busy} disabled={ws.archived || !selectedLinks.length} onClick={() => (selectedLinks.length >= LARGE_BATCH ? setConfirmBatch(true) : void restore())}>
            <ExternalLink className="size-4" aria-hidden /> {selectedLinks.length === ws.links.length ? 'Restore' : `Open ${selectedLinks.length} selected`}
          </Button>
          <Button onClick={() => setSaving(true)} disabled={ws.archived}>
            Save open tabs
          </Button>
        </div>
      </div>
      {ws.archived && <Notice tone="info">This workspace is archived. Unarchive it to open or change its links. The client and their records are not affected.</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      {ws.links.length === 0 ? (
        <p className="text-muted">No links yet. Add an address below, or use Save open tabs.</p>
      ) : (
        <table className="w-full text-body" aria-label="Saved links">
          <thead>
            <tr className="text-left text-meta text-muted">
              <th className="w-8 py-1">
                <input
                  type="checkbox"
                  aria-label="Select all links"
                  checked={selectedLinks.length === ws.links.length}
                  onChange={(e) => setExcluded(e.target.checked ? new Set() : new Set(ws.links.map((l) => l.id)))}
                />
              </th>
              <th className="py-1">Page</th>
              <th className="w-32 py-1">Category</th>
              <th className="w-28 py-1"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {ws.links.map((l, i) => (
              <tr key={l.id} className="border-t border-line align-top" data-link={l.url}>
                <td className="py-2">
                  <input
                    type="checkbox"
                    aria-label={`Open ${l.title}`}
                    checked={!excluded.has(l.id)}
                    onChange={(e) => {
                      const n = new Set(excluded);
                      if (e.target.checked) n.delete(l.id);
                      else n.add(l.id);
                      setExcluded(n);
                    }}
                  />
                </td>
                <td className="py-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{l.title}</span>
                    {open.has(l.id) && <Badge tone="success">Open</Badge>}
                    {l.keepsSensitive && <Badge tone="warning">Keeps token</Badge>}
                  </div>
                  <div className="break-all text-meta text-muted">{l.url}</div>
                </td>
                <td className="py-2">
                  <select
                    aria-label={`Category of ${l.title}`}
                    value={l.category}
                    disabled={ws.archived}
                    onChange={(e) => void run(() => wsRepo.setLink(ws.id, l.id, { category: e.target.value as LinkCategory }))}
                    className="min-h-10 w-full rounded-control border border-line bg-surface px-2 text-body"
                  >
                    {LINK_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-2">
                  <div className="flex justify-end gap-1">
                    <IconBtn label={`Move ${l.title} up`} disabled={ws.archived || i === 0} onClick={() => void run(() => wsRepo.moveLink(ws.id, l.id, -1))}>
                      <ArrowUp className="size-4" />
                    </IconBtn>
                    <IconBtn label={`Move ${l.title} down`} disabled={ws.archived || i === ws.links.length - 1} onClick={() => void run(() => wsRepo.moveLink(ws.id, l.id, 1))}>
                      <ArrowDown className="size-4" />
                    </IconBtn>
                    <IconBtn label={`Remove ${l.title}`} disabled={ws.archived} onClick={() => void run(() => wsRepo.removeLink(ws.id, l.id))}>
                      <Trash2 className="size-4" />
                    </IconBtn>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {!ws.archived && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await wsRepo.addLinks(ws.id, [{ url: newUrl, category: guessCategory(newUrl, cases.map((c) => c.portalOrigin).filter(Boolean)) }]);
              if (r.invalid.length) throw new Error('Only http and https addresses can be saved.');
              const removed = cleanLink(newUrl).removed;
              setNewUrl('');
              if (r.skipped) setMsg({ tone: 'info', text: 'That link is already in this workspace.' });
              else if (removed.length) setMsg({ tone: 'warning', text: `Saved without: ${removed.join(', ')}.` });
            });
          }}
        >
          <TextField label="Add a link" className="min-w-64 flex-1" type="url" placeholder="https://apply.example.edu/application" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
          <Button type="submit" disabled={!newUrl.trim()}>
            Add link
          </Button>
        </form>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <TextField label="Workspace name" value={name} disabled={ws.archived} onChange={(e) => setName(e.target.value)} onBlur={() => name !== ws.name && void run(() => wsRepo.update(ws.id, { name }))} />
        <SelectField label="Case" value={ws.caseId} disabled={ws.archived} onChange={(e) => void run(() => wsRepo.update(ws.id, { caseId: e.target.value }))}>
          <option value="">No case</option>
          {cases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.data.institution}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField label="Status note" placeholder="e.g. Waiting for the offer letter" value={statusNote} disabled={ws.archived} onChange={(e) => setStatusNote(e.target.value)} onBlur={() => statusNote !== ws.statusNote && void run(() => wsRepo.update(ws.id, { statusNote }))} />
      <TextArea label="Notes" value={notes} disabled={ws.archived} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== ws.notes && void run(() => wsRepo.update(ws.id, { notes }))} />

      <div className="flex flex-wrap gap-2 border-t border-line pt-4">
        <Button onClick={() => void run(() => wsRepo.setArchived(ws.id, !ws.archived))}>
          {ws.archived ? <ArchiveRestore className="size-4" aria-hidden /> : <Archive className="size-4" aria-hidden />} {ws.archived ? 'Unarchive' : 'Archive'}
        </Button>
        <Button variant="danger" onClick={() => setConfirmDelete(true)}>
          <Trash2 className="size-4" aria-hidden /> Delete workspace
        </Button>
      </div>
      <p className="text-meta text-muted">ARGES never closes tabs. Restore reuses tabs from this workspace that are still open and adds the rest to its group.</p>

      <ConfirmDialog open={confirmBatch} title={`Open ${selectedLinks.length} tabs?`} confirmLabel={`Open ${selectedLinks.length} tabs`} onCancel={() => setConfirmBatch(false)} onConfirm={() => void restore()}>
        This opens {selectedLinks.length} pages at once in a new tab group. Pages that need a login will ask you to sign in.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this workspace?"
        confirmLabel="Delete workspace"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void wsRepo.remove(ws.id).then(onDeleted);
        }}
      >
        Its saved links and notes are deleted. Open tabs, the client and their cases are not affected. Archive keeps it instead.
      </ConfirmDialog>
      {saving && <SaveTabs ws={ws} portalOrigins={cases.map((c) => c.portalOrigin).filter(Boolean)} onClose={() => setSaving(false)} onSaved={(text) => { setSaving(false); setMsg({ tone: 'success', text }); onChange(ws.id); }} />}
    </Card>
  );
}

function IconBtn({ label, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className="flex size-9 cursor-pointer items-center justify-center rounded-control border border-line hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40">
      {children}
    </button>
  );
}

/** Pick open tabs to save. Reading other tabs' addresses needs the optional "tabs" permission, asked for on click. */
function SaveTabs({ ws, portalOrigins, onClose, onSaved }: { ws: Workspace; portalOrigins: string[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [access, setAccess] = useState<boolean | null>(null);
  const [tabs, setTabs] = useState<OpenTab[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [keep, setKeep] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const all = (await listOpenTabs()).filter((t) => !t.url.startsWith(location.origin));
    setTabs(all);
  }
  useEffect(() => {
    void hasTabsAccess().then((a) => {
      setAccess(a);
      if (a) void load();
    });
  }, []);

  const saved = new Set(ws.links.map((l) => l.url));

  async function save() {
    setError(null);
    try {
      const inputs = (tabs ?? []).filter((t) => picked.has(t.tabId)).map((t) => ({ url: t.url, title: t.title, category: guessCategory(t.url, portalOrigins), keepSensitive: keep.has(t.tabId) }));
      const r = await getWorkspaces().addLinks(ws.id, inputs);
      onSaved(`Saved ${r.added} ${r.added === 1 ? 'link' : 'links'}${r.skipped ? ` (${r.skipped} already saved)` : ''}. Only addresses and titles are kept: no cookies, logins or form contents.`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Modal open wide title="Save open tabs to this workspace" onClose={onClose}>
      {access === null ? (
        <Spinner />
      ) : !access ? (
        <div className="flex flex-col gap-3">
          <p>To list your open tabs, Chrome needs to let ARGES read their addresses and titles. ARGES asks only now, and reads them only while this window is open.</p>
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                void requestTabsAccess().then((ok) => {
                  setAccess(ok);
                  if (ok) void load();
                  else setError('Chrome did not grant access. You can still add links by address.');
                })
              }
            >
              Allow reading open tabs
            </Button>
          </div>
          {error && <Notice tone="warning">{error}</Notice>}
        </div>
      ) : !tabs ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-3">
          {tabs.length === 0 ? (
            <p className="text-muted">No web pages are open.</p>
          ) : (
            <ul aria-label="Open tabs" className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
              {tabs.map((t) => {
                let clean: ReturnType<typeof cleanLink> | null = null;
                try {
                  clean = cleanLink(t.url);
                } catch {
                  clean = null;
                }
                const already = clean ? saved.has(clean.url) : false;
                return (
                  <li key={t.tabId} className="rounded-control border border-line p-2">
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        disabled={!clean || already}
                        checked={picked.has(t.tabId)}
                        onChange={(e) => {
                          const n = new Set(picked);
                          if (e.target.checked) n.add(t.tabId);
                          else n.delete(t.tabId);
                          setPicked(n);
                        }}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="font-medium">{t.title || t.url}</span>
                        <span className="break-all text-meta text-muted">{clean && !keep.has(t.tabId) ? clean.url : t.url}</span>
                        {already && <span className="text-meta text-muted">Already saved</span>}
                      </span>
                    </label>
                    {clean && (clean.removed.length > 0 || clean.suspiciousPath) && !already && (
                      <div className="mt-2 ml-6 flex flex-col gap-1 text-meta">
                        {clean.removed.length > 0 && <span className="text-warning">Removed before saving: {clean.removed.join(', ')}.</span>}
                        {clean.suspiciousPath && <span className="text-warning">The address itself may contain a one-time token. Check it before saving.</span>}
                        {clean.removed.length > 0 && (
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={keep.has(t.tabId)}
                              onChange={(e) => {
                                const n = new Set(keep);
                                if (e.target.checked) n.add(t.tabId);
                                else n.delete(t.tabId);
                                setKeep(n);
                              }}
                            />
                            Keep the full address (I checked it holds no password or sign-in token)
                          </label>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!picked.size} onClick={() => void save()}>
              Save {picked.size || ''} {picked.size === 1 ? 'link' : 'links'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
