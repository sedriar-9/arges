import { CheckCircle2, Circle, Download, FileText, Image as ImageIcon, Merge, RotateCw, ScanText, Scissors, Settings2, Shrink, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ClientPicker } from '../components/ClientPicker';
import { PassportReader } from '../components/PassportReader';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Notice, PageHeader, Spinner, TextField, cx, formatBytes } from '../components/ui';
import { CATEGORIES, CATEGORY_LABELS } from '../modules/docready/classify';
import { DEFAULT_TEMPLATE, docProblems, evaluateChecklist, type ChecklistTemplate } from '../modules/docready/checklist';
import { getDocuments, type AddResult, type DocumentItem } from '../modules/docready/documents';
import { buildZip, exportNames, manifestText } from '../modules/docready/export';
import type { FileKind } from '../modules/docready/files';
import { deleteChecklist, listChecklists, saveChecklist } from '../modules/docready/templates';
import { extractPages, mergeToPdf, parsePageRanges, rotatePdf } from '../modules/docready/pdfops';
import { getRepos, type Client } from '../repositories/repos';
import type { DocumentCategory } from '../repositories/db';
import { useSelection } from '../state/selection';

const PREF = 'arges.docready.checklist';

export function DocReady() {
  const [sel, setSel] = useSelection();
  return (
    <>
      <PageHeader title="DocReady" description="Collect a client's documents, check them against an institution checklist, fix names and formats, and export." />
      <div className="mb-4 max-w-md">
        <ClientPicker value={sel.clientId} onChange={(id) => void setSel(id)} label="Current client" />
      </div>
      {sel.clientId ? <ClientDocuments key={sel.clientId} clientId={sel.clientId} /> : <Card><EmptyState icon={FileText} title="No client selected">Choose a client to see and prepare their documents.</EmptyState></Card>}
    </>
  );
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function ClientDocuments({ clientId }: { clientId: string }) {
  const [client, setClient] = useState<Client | null>(null);
  const [docs, setDocs] = useState<DocumentItem[] | null>(null);
  const [templates, setTemplates] = useState<ChecklistTemplate[]>([DEFAULT_TEMPLATE]);
  const [tplId, setTplId] = useState<string>(() => localStorage.getItem(PREF) ?? DEFAULT_TEMPLATE.id);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [added, setAdded] = useState<AddResult | null>(null);
  const [editTpl, setEditTpl] = useState<ChecklistTemplate | null>(null);
  const [split, setSplit] = useState<DocumentItem | null>(null);
  const [resize, setResize] = useState(false);
  const [compress, setCompress] = useState<DocumentItem | null>(null);
  const [ocrDoc, setOcrDoc] = useState<DocumentItem | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null);

  const tpl = templates.find((t) => t.id === tplId) ?? templates[0]!;
  const reload = async () => setDocs(await getDocuments().list(clientId));

  useEffect(() => {
    void getRepos().getClient(clientId).then(setClient, () => setClient(null));
    void reload();
    void listChecklists().then(setTemplates);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId]);

  const chosen = useMemo(() => (docs ?? []).filter((d) => selected.has(d.id)), [docs, selected]);
  const single = chosen.length === 1 ? chosen[0]! : null;

  useEffect(() => {
    if (!single) return setPreview(null);
    let alive = true;
    let url: string | null = null;
    void (async () => {
      try {
        const { previewUrl } = await import('../modules/docready/images');
        url = await previewUrl(await getDocuments().bytes(single.id), single.meta.kind);
        if (alive) setPreview({ id: single.id, url });
      } catch {
        if (alive) setPreview(null);
      }
    })();
    return () => {
      alive = false;
      if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, [single]);

  if (!docs || !client) return <Spinner />;

  const facts = docs.map((d) => ({ id: d.id, category: d.category, kind: d.meta.kind, size: d.meta.size, pages: d.meta.pages }));
  const status = evaluateChecklist(facts, tpl);
  const who = { clientId: client.externalId, family: client.data.familyName, given: client.data.givenName };
  const names = new Map(exportNames(docs, tpl, who).map((e) => [e.doc.id, e.fileName]));

  async function run(label: string, fn: () => Promise<string | void>) {
    setBusy(label);
    setNotice(null);
    try {
      const msg = await fn();
      await reload();
      if (msg) setNotice({ tone: 'success', text: msg });
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'That did not work.' });
    } finally {
      setBusy(null);
    }
  }

  async function onFiles(list: FileList | null) {
    if (!list?.length) return;
    const files = await Promise.all(Array.from(list).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    await run('add', async () => {
      const r = await getDocuments().addFiles(clientId, files);
      setAdded(r);
    });
  }

  const D = getDocuments();
  const bytesOf = (d: DocumentItem) => D.bytes(d.id);
  const stem = (n: string) => n.replace(/\.[a-z0-9]+$/i, '');

  const merge = () =>
    run('merge', async () => {
      const parts = await Promise.all(chosen.map(async (d) => ({ kind: d.meta.kind, bytes: await bytesOf(d) })));
      const out = await mergeToPdf(parts);
      const doc = await D.addDerived(clientId, chosen, out, { name: chosen.length === 1 ? `${stem(chosen[0]!.meta.name)}.pdf` : `merged-${chosen.length}-files.pdf`, operation: chosen.every((d) => d.meta.kind !== 'pdf') ? 'images-to-pdf' : 'merge' });
      setSelected(new Set([doc.id]));
      return `Created ${doc.meta.name} (${doc.meta.pages} pages). The original files are unchanged.`;
    });

  const rotate = () =>
    run('rotate', async () => {
      const { rotateImage } = await import('../modules/docready/images');
      const made: string[] = [];
      for (const d of chosen) {
        if (d.meta.signed) throw new Error(`${d.meta.name} is digitally signed. Rotating would break the signature, so it is left as it is.`);
        const b = await bytesOf(d);
        const out = d.meta.kind === 'pdf' ? await rotatePdf(b, 90) : await rotateImage(b, d.meta.kind, 90);
        made.push((await D.addDerived(clientId, [d], out, { name: d.meta.name, operation: 'rotate' })).id);
      }
      setSelected(new Set(made));
      return `Rotated ${made.length} file${made.length === 1 ? '' : 's'} 90° clockwise as new copies.`;
    });

  const remove = () =>
    run('delete', async () => {
      for (const d of chosen) await D.remove(d.id);
      setSelected(new Set());
      return `Deleted ${chosen.length} file${chosen.length === 1 ? '' : 's'}.`;
    });

  const exportZip = () =>
    run('export', async () => {
      const entries = exportNames(chosen, tpl, who);
      const manifest = manifestText(entries, docs, tpl, { clientId: client.externalId, name: client.data.displayName });
      const blob = await buildZip(entries, (id) => D.bytes(id), manifest);
      download(blob, `${client.externalId.replace(/[^\w-]/g, '_')}-documents.zip`);
      return `Exported ${entries.length} file${entries.length === 1 ? '' : 's'} with manifest.txt.`;
    });

  const downloadOne = (d: DocumentItem) =>
    run('download', async () => {
      download(new Blob([await bytesOf(d)], { type: d.meta.mime }), names.get(d.id) ?? d.meta.name);
    });

  const toggle = (id: string) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
  const allImages = chosen.length > 0 && chosen.every((d) => d.meta.kind !== 'pdf');

  return (
    <div className="grid gap-6 xl:grid-cols-[260px_1fr_300px]">
      {/* Checklist */}
      <Card className="flex flex-col gap-3 self-start p-4">
        <label className="flex flex-col gap-1 text-body font-medium">
          Checklist
          <select
            className="min-h-10 rounded-control border border-line bg-surface px-2 text-body font-normal"
            value={tpl.id}
            onChange={(e) => {
              setTplId(e.target.value);
              localStorage.setItem(PREF, e.target.value);
            }}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.institution}
              </option>
            ))}
          </select>
        </label>
        <ul className="flex flex-col gap-1" aria-label="Checklist status">
          {status.categories.map((c) => (
            <li key={c.category} className="flex items-center gap-2">
              {c.ok ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : <Circle className="size-4 text-warning" aria-hidden />}
              <span>{c.label}</span>
              <span className="ml-auto text-meta text-muted">{c.ok ? 'ready' : c.count ? 'fix' : 'missing'}</span>
            </li>
          ))}
        </ul>
        <Badge tone={status.complete ? 'success' : 'warning'}>{status.complete ? 'Complete' : 'Incomplete'}</Badge>
        <p className="text-meta text-muted">
          Formats: {tpl.formats.map((f) => f.toUpperCase()).join(', ')}
          {tpl.maxBytes ? ` · max ${formatBytes(tpl.maxBytes)}` : ''}
          {tpl.maxPages ? ` · max ${tpl.maxPages} pages` : ''} · names: {tpl.naming}
        </p>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => setEditTpl({ ...tpl })}>
            <Settings2 className="size-4" aria-hidden /> Edit
          </Button>
          <Button variant="ghost" onClick={() => setEditTpl({ ...DEFAULT_TEMPLATE, id: '', institution: '' })}>
            New
          </Button>
        </div>
      </Card>

      {/* Files */}
      <div className="flex min-w-0 flex-col gap-4">
        <label
          className="flex cursor-pointer flex-col items-center gap-2 rounded-card border-2 border-dashed border-line bg-surface p-6 text-center hover:border-primary"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void onFiles(e.dataTransfer.files);
          }}
        >
          <Upload className="size-6 text-muted" aria-hidden />
          <span className="font-medium">Add files</span>
          <span className="text-meta text-muted">PDF, JPEG or PNG, up to 25 MB each. Stored encrypted on this computer.</span>
          <input type="file" multiple accept="application/pdf,image/jpeg,image/png" className="sr-only" aria-label="Add documents" onChange={(e) => void onFiles(e.target.files).then(() => (e.target.value = ''))} />
        </label>

        {added && (added.rejected.length > 0 || added.duplicates.length > 0 || added.added.length > 0) && (
          <Notice tone={added.rejected.length ? 'warning' : 'success'} title={`Added ${added.added.length} file${added.added.length === 1 ? '' : 's'}`}>
            {added.rejected.map((r) => (
              <p key={r.name}>
                Not added: {r.name}: {r.message}
              </p>
            ))}
            {added.duplicates.length > 0 && <p>Already here (skipped): {added.duplicates.join(', ')}</p>}
          </Notice>
        )}
        {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}

        <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Document actions">
          <Button onClick={() => void merge()} disabled={!chosen.length || !!busy} busy={busy === 'merge'}>
            <Merge className="size-4" aria-hidden /> {allImages ? 'Images to PDF' : 'Merge to PDF'}
          </Button>
          <Button onClick={() => void rotate()} disabled={!chosen.length || !!busy} busy={busy === 'rotate'}>
            <RotateCw className="size-4" aria-hidden /> Rotate
          </Button>
          <Button onClick={() => setSplit(single)} disabled={!single || single.meta.kind !== 'pdf' || single.meta.pages < 2 || !!busy}>
            <Scissors className="size-4" aria-hidden /> Extract pages
          </Button>
          <Button onClick={() => setResize(true)} disabled={!allImages || !!busy}>
            <ImageIcon className="size-4" aria-hidden /> Resize
          </Button>
          <Button onClick={() => setCompress(single)} disabled={!single || single.meta.kind !== 'pdf' || !!busy}>
            <Shrink className="size-4" aria-hidden /> Compress
          </Button>
          <Button onClick={() => setOcrDoc(single)} disabled={!single || !!busy}>
            <ScanText className="size-4" aria-hidden /> Read passport
          </Button>
          <Button variant="primary" onClick={() => void exportZip()} disabled={!chosen.length || !!busy} busy={busy === 'export'}>
            <Download className="size-4" aria-hidden /> Export ZIP
          </Button>
          <Button variant="ghost" onClick={() => setConfirmDelete(true)} disabled={!chosen.length || !!busy} aria-label="Delete selected">
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>

        <Card className="overflow-x-auto">
          {!docs.length ? (
            <EmptyState icon={FileText} title="No documents yet">Add the client’s passport, transcripts, certificates and photos.</EmptyState>
          ) : (
            <table className="w-full text-left">
              <thead className="border-b border-line bg-surface-2 text-meta text-muted">
                <tr>
                  <th className="px-3 py-2">
                    <input
                      type="checkbox"
                      className="size-4"
                      aria-label="Select all"
                      checked={selected.size === docs.length}
                      onChange={(e) => setSelected(e.target.checked ? new Set(docs.map((d) => d.id)) : new Set())}
                    />
                  </th>
                  <th className="px-3 py-2 font-medium">Original file</th>
                  <th className="px-3 py-2 font-medium">Category</th>
                  <th className="px-3 py-2 font-medium">Pages</th>
                  <th className="px-3 py-2 font-medium">Size</th>
                  <th className="px-3 py-2 font-medium">Export name</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => {
                  const problems = docProblems({ id: d.id, category: d.category, kind: d.meta.kind, size: d.meta.size, pages: d.meta.pages }, tpl);
                  return (
                    <tr key={d.id} className={cx('border-b border-line align-top last:border-0', selected.has(d.id) && 'bg-primary-soft/50')} data-doc={d.meta.name}>
                      <td className="px-3 py-2">
                        <input type="checkbox" className="size-4" checked={selected.has(d.id)} onChange={() => toggle(d.id)} aria-label={`Select ${d.meta.name}`} />
                      </td>
                      <td className="max-w-56 px-3 py-2">
                        <button type="button" className="cursor-pointer break-words text-left text-primary underline" onClick={() => void downloadOne(d)} title="Download this file">
                          {d.meta.name}
                        </button>
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {d.meta.derivedFrom?.length ? <Badge tone="neutral">{d.meta.operation ?? 'copy'}</Badge> : null}
                          {d.meta.signed && <Badge tone="info">Signed PDF</Badge>}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <select
                          aria-label={`Category of ${d.meta.name}`}
                          className={cx('min-h-9 rounded-control border bg-surface px-2 text-body', d.category === 'unsorted' ? 'border-warning' : 'border-line')}
                          value={d.category}
                          onChange={(e) => void run('category', async () => void (await D.update(d.id, { category: e.target.value as DocumentCategory })))}
                        >
                          {d.category === 'unsorted' && <option value="unsorted">Choose…</option>}
                          {CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {CATEGORY_LABELS[c]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">{d.meta.pages}</td>
                      <td className="whitespace-nowrap px-3 py-2">{formatBytes(d.meta.size)}</td>
                      <td className="px-3 py-2">
                        <input
                          className="min-h-9 w-full min-w-40 rounded-control border border-line bg-surface px-2 font-mono text-meta"
                          aria-label={`Export name for ${d.meta.name}`}
                          defaultValue={d.meta.targetName ?? ''}
                          placeholder={names.get(d.id)}
                          onBlur={(e) => {
                            if (e.target.value !== (d.meta.targetName ?? '')) void run('rename', async () => void (await D.update(d.id, { targetName: e.target.value })));
                          }}
                        />
                      </td>
                      <td className="px-3 py-2">
                        {problems.length ? (
                          <ul className="text-meta text-warning">
                            {problems.map((p) => (
                              <li key={p}>{p}</li>
                            ))}
                          </ul>
                        ) : (
                          <Badge tone="success">OK</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
        <p className="text-meta text-muted">Every change makes a new copy; originals are never changed. Uploading to a portal stays a manual step.</p>
      </div>

      {/* Preview */}
      <Card className="flex flex-col gap-2 self-start p-4">
        <h2 className="font-semibold">Preview</h2>
        {single && preview?.id === single.id ? (
          <>
            <img src={preview.url} alt={`Preview of ${single.meta.name}`} className="w-full rounded-control border border-line" />
            <p className="text-meta text-muted">
              {single.meta.kind.toUpperCase()} · {single.meta.pages} page{single.meta.pages === 1 ? '' : 's'} · {formatBytes(single.meta.size)}
              {single.meta.width ? ` · ${single.meta.width}×${single.meta.height}px` : ''}
            </p>
          </>
        ) : (
          <p className="text-meta text-muted">{single ? 'Loading…' : 'Select one file to preview it.'}</p>
        )}
      </Card>

      {editTpl && (
        <ChecklistEditor
          value={editTpl}
          onClose={() => setEditTpl(null)}
          onSaved={async (t) => {
            setTemplates(await listChecklists());
            setTplId(t.id);
            localStorage.setItem(PREF, t.id);
            setEditTpl(null);
          }}
          onDeleted={async () => {
            setTemplates(await listChecklists());
            setTplId(DEFAULT_TEMPLATE.id);
            setEditTpl(null);
          }}
        />
      )}
      <SplitDialog doc={split} onClose={() => setSplit(null)} onDone={async (msg) => { setSplit(null); await reload(); setNotice({ tone: 'success', text: msg }); }} />
      {resize && <ResizeDialog docs={chosen} onClose={() => setResize(false)} onDone={async (msg) => { setResize(false); await reload(); setNotice({ tone: 'success', text: msg }); }} />}
      <CompressDialog doc={compress} onClose={() => setCompress(null)} onDone={async (msg) => { setCompress(null); await reload(); setNotice({ tone: 'success', text: msg }); }} />
      <Modal open={!!ocrDoc} title="Read passport" onClose={() => setOcrDoc(null)} wide>
        {ocrDoc && <PassportReader clientId={clientId} fromDocument={ocrDoc} />}
      </Modal>
      <ConfirmDialog open={confirmDelete} title="Delete the selected files?" confirmLabel="Delete" danger onCancel={() => setConfirmDelete(false)} onConfirm={() => { setConfirmDelete(false); void remove(); }}>
        {chosen.length} file{chosen.length === 1 ? '' : 's'} will be removed from ARGES. Copies already exported are not affected.
      </ConfirmDialog>
    </div>
  );
}

function ChecklistEditor({ value, onClose, onSaved, onDeleted }: { value: ChecklistTemplate; onClose: () => void; onSaved: (t: ChecklistTemplate) => void; onDeleted: () => void }) {
  const [t, setT] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const formats: FileKind[] = ['pdf', 'jpeg', 'png'];
  return (
    <Modal open title={value.id ? 'Edit checklist' : 'New checklist'} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <TextField label="Institution or checklist name" value={t.institution} onChange={(e) => setT({ ...t, institution: e.target.value })} />
        <fieldset>
          <legend className="mb-1 font-medium">Required documents</legend>
          <div className="grid grid-cols-2 gap-1">
            {CATEGORIES.map((c) => (
              <label key={c} className="flex items-center gap-2 text-meta">
                <input type="checkbox" className="size-4" checked={t.required.includes(c)} onChange={(e) => setT({ ...t, required: e.target.checked ? [...t.required, c] : t.required.filter((x) => x !== c) })} />
                {CATEGORY_LABELS[c]}
              </label>
            ))}
          </div>
        </fieldset>
        <TextField label="File naming" value={t.naming} onChange={(e) => setT({ ...t, naming: e.target.value })} hint="Use {clientId}, {family}, {given}, {category} and {n}." />
        <fieldset>
          <legend className="mb-1 font-medium">Accepted formats</legend>
          <div className="flex gap-4">
            {formats.map((f) => (
              <label key={f} className="flex items-center gap-2 text-meta">
                <input type="checkbox" className="size-4" checked={t.formats.includes(f)} onChange={(e) => setT({ ...t, formats: e.target.checked ? [...t.formats, f] : t.formats.filter((x) => x !== f) })} />
                {f.toUpperCase()}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Max size per file (MB, 0 = none)" type="number" min={0} step={0.5} value={String(t.maxBytes / 1024 / 1024)} onChange={(e) => setT({ ...t, maxBytes: Number(e.target.value) * 1024 * 1024 })} />
          <TextField label="Max pages per file (0 = none)" type="number" min={0} value={String(t.maxPages)} onChange={(e) => setT({ ...t, maxPages: Number(e.target.value) })} />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-between gap-2">
          {value.id && value.id !== DEFAULT_TEMPLATE.id ? (
            <Button variant="ghost" onClick={() => void deleteChecklist(value.id).then(onDeleted)}>
              Delete checklist
            </Button>
          ) : (
            <span />
          )}
          <Button
            variant="primary"
            onClick={() =>
              void saveChecklist(t).then(onSaved, (e: unknown) => setError(e instanceof Error ? e.message : 'Could not save.'))
            }
          >
            Save checklist
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function SplitDialog({ doc, onClose, onDone }: { doc: DocumentItem | null; onClose: () => void; onDone: (msg: string) => void }) {
  const [ranges, setRanges] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!doc) return null;
  async function go() {
    setError(null);
    setBusy(true);
    try {
      const pages = parsePageRanges(ranges, doc!.meta.pages);
      const D = getDocuments();
      const out = await extractPages(await D.bytes(doc!.id), pages);
      const made = await D.addDerived(doc!.clientId, [doc!], out, { name: `${doc!.meta.name.replace(/\.pdf$/i, '')}-p${ranges.replace(/\s+/g, '')}.pdf`, operation: 'extract-pages' });
      onDone(`Created ${made.meta.name} with ${made.meta.pages} page${made.meta.pages === 1 ? '' : 's'}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not extract the pages.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open title={`Extract pages from ${doc.meta.name}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <TextField label={`Pages to keep (1–${doc.meta.pages})`} value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder="1-2, 4" hint="The pages go into a new PDF in this order of page numbers. Run it again for each part to split a file." error={error} />
        <Button variant="primary" busy={busy} onClick={() => void go()}>
          Create new PDF
        </Button>
      </div>
    </Modal>
  );
}

function ResizeDialog({ docs, onClose, onDone }: { docs: DocumentItem[]; onClose: () => void; onDone: (msg: string) => void }) {
  const [side, setSide] = useState('1600');
  const [quality, setQuality] = useState('85');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const { resizeImage } = await import('../modules/docready/images');
      const D = getDocuments();
      let before = 0;
      let after = 0;
      for (const d of docs) {
        const r = await resizeImage(await D.bytes(d.id), d.meta.kind, Math.max(200, Number(side) || 1600), Math.min(0.95, Math.max(0.4, Number(quality) / 100)));
        const made = await D.addDerived(d.clientId, [d], r.bytes, { name: `${d.meta.name.replace(/\.(png|jpe?g)$/i, '')}-resized.jpg`, operation: 'resize' });
        before += d.meta.size;
        after += made.meta.size;
      }
      onDone(`Resized ${docs.length} image${docs.length === 1 ? '' : 's'}: ${formatBytes(before)} → ${formatBytes(after)}. Check that text is still readable.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not resize.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open title={`Resize ${docs.length} image${docs.length === 1 ? '' : 's'}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <TextField label="Longest side (pixels)" type="number" min={200} value={side} onChange={(e) => setSide(e.target.value)} />
        <TextField label="JPEG quality (40–95)" type="number" min={40} max={95} value={quality} onChange={(e) => setQuality(e.target.value)} hint="Lower quality makes smaller files but can blur small print." error={error} />
        <Button variant="primary" busy={busy} onClick={() => void go()}>
          Create resized copies
        </Button>
      </div>
    </Modal>
  );
}

function CompressDialog({ doc, onClose, onDone }: { doc: DocumentItem | null; onClose: () => void; onDone: (msg: string) => void }) {
  const [dpi, setDpi] = useState('150');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!doc) return null;
  async function go() {
    setError(null);
    try {
      const { rasterizePdf } = await import('../modules/docready/images');
      const D = getDocuments();
      const pages = await rasterizePdf(await D.bytes(doc!.id), Math.min(300, Math.max(72, Number(dpi) || 150)), 0.75, (n, of) => setStatus(`Page ${n} of ${of}…`));
      const out = await mergeToPdf(pages);
      const made = await D.addDerived(doc!.clientId, [doc!], out, { name: `${doc!.meta.name.replace(/\.pdf$/i, '')}-compressed.pdf`, operation: 'compress' });
      onDone(
        made.meta.size < doc!.meta.size
          ? `Compressed copy: ${formatBytes(doc!.meta.size)} → ${formatBytes(made.meta.size)}. Check that it is still readable.`
          : `The compressed copy is not smaller (${formatBytes(made.meta.size)}). Keep the original, or try a lower resolution.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not compress.');
    } finally {
      setStatus(null);
    }
  }
  return (
    <Modal open title={`Compress ${doc.meta.name}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <Notice tone="warning" title="This turns every page into a picture">
          Text in the copy can no longer be selected or searched, small print may blur, and any digital signature is lost. The original stays as it is.
          There is no guarantee the copy reaches a size limit.
        </Notice>
        {doc.meta.signed && <Notice tone="error">This PDF is digitally signed. Institutions usually need the signed original; send that instead if you can.</Notice>}
        <TextField label="Resolution (dpi, 72–300)" type="number" min={72} max={300} value={dpi} onChange={(e) => setDpi(e.target.value)} error={error} />
        {status && <p role="status" className="text-meta text-muted">{status}</p>}
        <Button variant="primary" busy={!!status} onClick={() => void go()}>
          Create compressed copy
        </Button>
      </div>
    </Modal>
  );
}
