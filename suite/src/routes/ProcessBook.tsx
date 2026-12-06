import { ArrowDown, ArrowUp, BookOpen, Copy, Download, Eye, FileUp, ImagePlus, Layers, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../components/FillPanel';
import { RedactionEditor } from '../components/RedactionEditor';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Notice, PageHeader, Spinner, TextArea, TextField, cx, formatDateTime } from '../components/ui';
import { buildSopZip, readSopFile, toHtml, toMarkdown } from '../modules/processbook/export';
import { getSops, type Sop, type SopStep } from '../modules/processbook/sops';

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const fileBase = (s: Sop) => `${s.title.replace(/[^\w-]+/g, '_').replace(/^_|_$/g, '') || 'guide'}_v${s.version}`;

/** ProcessBook (spec §4.6): guides recorded from the side panel, edited and exported here. */
export function ProcessBook() {
  const [sops, setSops] = useState<Sop[] | null>(null);
  const [current, setCurrent] = useState<Sop | null>(null);
  const [dirty, setDirty] = useState(false);
  const [query, setQuery] = useState('');
  const [msg, setMsg] = useState<{ tone: 'success' | 'warning' | 'error' | 'info'; text: string } | null>(null);
  const [selectedStep, setSelectedStep] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  async function reload(selectId?: string) {
    const list = await getSops().list();
    setSops(list);
    const id = selectId ?? current?.id;
    const pick = list.find((s) => s.id === id) ?? null;
    setCurrent(pick);
    setDirty(false);
  }
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = (sops ?? []).filter((s) => !query || `${s.title} ${s.tags.join(' ')} ${s.ownerLabel}`.toLowerCase().includes(query.toLowerCase()));
  const edit = (patch: Partial<Sop>) => {
    if (!current) return;
    setCurrent({ ...current, ...patch });
    setDirty(true);
  };
  const editStep = (id: string, patch: Partial<SopStep>) => current && edit({ steps: current.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const move = (i: number, d: -1 | 1) => {
    if (!current) return;
    const steps = [...current.steps];
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    [steps[i], steps[j]] = [steps[j]!, steps[i]!];
    edit({ steps });
  };

  async function choose(id: string) {
    if (dirty && !window.confirm('Discard unsaved changes to this guide?')) return;
    setMsg(null);
    setSelectedStep(null);
    await reload(id);
  }

  async function save() {
    if (!current) return;
    try {
      await getSops().save(current);
      await reload(current.id);
      setMsg({ tone: 'success', text: 'Guide saved.' });
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    }
  }

  async function exportAs(kind: 'zip' | 'md' | 'html') {
    if (!current) return;
    if (dirty) await save();
    const sop = current;
    if (kind === 'zip') download(`${fileBase(sop)}.zip`, (await buildSopZip(sop, (id) => getSops().imageBytes(id))) as BlobPart, 'application/zip');
    else if (kind === 'md') download(`${fileBase(sop)}.md`, toMarkdown(sop, new Map()), 'text/markdown');
    else {
      const imgs = new Map<string, Uint8Array>();
      for (const s of sop.steps) if (s.imageId) imgs.set(s.imageId, await getSops().imageBytes(s.imageId));
      return toHtml(sop, imgs);
    }
  }

  async function preview() {
    const html = await exportAs('html');
    if (!html) return;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  async function importFile(f: File) {
    setMsg(null);
    try {
      const imp = await readSopFile(new Uint8Array(await f.arrayBuffer()));
      const sop = await getSops().importGuide(imp);
      await reload(sop.id);
      setMsg({ tone: imp.warnings.length ? 'warning' : 'success', text: `Imported “${sop.title}” (${sop.steps.length} steps).${imp.warnings.length ? ` ${imp.warnings.join(' ')}` : ''}` });
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    }
  }

  return (
    <>
      <PageHeader
        title="ProcessBook"
        description="Step-by-step guides for your team. Record one from the side panel's Record button, then edit, add redacted screenshots and export it here."
        actions={
          <>
            <input ref={importRef} type="file" accept=".zip,.json,application/zip,application/json" className="hidden" aria-label="Import guide file" onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} />
            <Button onClick={() => importRef.current?.click()}>
              <FileUp className="size-4" aria-hidden /> Import
            </Button>
            <Button
              variant="primary"
              onClick={() =>
                void getSops()
                  .create({ title: 'New guide', steps: [] })
                  .then((s) => reload(s.id))
              }
            >
              <Plus className="size-4" aria-hidden /> New guide
            </Button>
          </>
        }
      />
      {msg && (
        <div className="mb-4">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
      {!sops ? (
        <Spinner label="Loading guides" />
      ) : sops.length === 0 ? (
        <EmptyState icon={BookOpen} title="No guides yet">
          Open the page where the process starts, open the ARGES side panel and press Record. Use demo accounts where possible.
        </EmptyState>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[260px_minmax(0,1fr)_minmax(0,360px)]">
          <Card className="flex flex-col gap-3 p-4">
            <TextField label="Search guides" value={query} onChange={(e) => setQuery(e.target.value)} />
            <ul aria-label="Guides" className="flex flex-col gap-1">
              {shown.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => void choose(s.id)}
                    aria-current={current?.id === s.id || undefined}
                    className={cx('flex w-full cursor-pointer flex-col rounded-control px-2 py-2 text-left hover:bg-surface-2', current?.id === s.id && 'bg-surface-2')}
                  >
                    <span className={cx('text-body', current?.id === s.id && 'font-semibold text-primary')}>{s.title}</span>
                    <span className="text-meta text-muted">
                      v{s.version} · {s.steps.length} steps{s.ownerLabel ? ` · ${s.ownerLabel}` : ''}
                    </span>
                    {s.tags.length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {s.tags.map((t) => (
                          <Badge key={t} tone="neutral">
                            {t}
                          </Badge>
                        ))}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          {!current ? (
            <Card className="p-6 text-muted">Choose a guide.</Card>
          ) : (
            <Card className="flex flex-col gap-4 p-6">
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,12rem)]">
                <TextField label="Title" value={current.title} onChange={(e) => edit({ title: e.target.value })} />
                <TextField label="Owner" placeholder="e.g. Admissions team" value={current.ownerLabel} onChange={(e) => edit({ ownerLabel: e.target.value })} />
              </div>
              <TextField label="Tags (comma separated)" value={current.tags.join(', ')} onChange={(e) => edit({ tags: e.target.value.split(',').map((t) => t.trimStart()) })} />
              <TextArea label="Description" rows={2} value={current.description} onChange={(e) => edit({ description: e.target.value })} />
              <div className="flex flex-wrap items-center gap-2 border-y border-line py-3">
                <Button variant="primary" disabled={!dirty} onClick={() => void save()}>
                  Save
                </Button>
                <Button onClick={() => void preview()}>
                  <Eye className="size-4" aria-hidden /> Preview
                </Button>
                <Button onClick={() => void exportAs('zip')}>
                  <Download className="size-4" aria-hidden /> Export ZIP
                </Button>
                <Button onClick={() => void exportAs('md')}>Markdown</Button>
                <Button onClick={() => void getSops().duplicate(current.id).then((s) => reload(s.id))}>
                  <Copy className="size-4" aria-hidden /> Duplicate
                </Button>
                <Button onClick={() => void getSops().newVersion(current.id).then((s) => reload(s.id))}>
                  <Layers className="size-4" aria-hidden /> New version
                </Button>
                <Button variant="danger" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="size-4" aria-hidden /> Delete
                </Button>
                <span className="text-meta text-muted">
                  v{current.version} · saved {formatDateTime(current.updatedAt)}
                </span>
              </div>
              <ol aria-label="Steps" className="flex flex-col gap-3">
                {current.steps.map((s, i) => (
                  <li key={s.id} className={cx('rounded-card border p-3', selectedStep === s.id ? 'border-primary' : 'border-line')} onFocus={() => setSelectedStep(s.id)} onClick={() => setSelectedStep(s.id)}>
                    <div className="flex items-start gap-2">
                      <span className="mt-2 w-6 shrink-0 text-meta font-semibold text-muted">{i + 1}.</span>
                      <div className="flex min-w-0 flex-1 flex-col gap-2">
                        <TextField label={`Step ${i + 1} title`} value={s.title} onChange={(e) => editStep(s.id, { title: e.target.value })} />
                        <TextArea label="Instruction" rows={2} value={s.instruction} onChange={(e) => editStep(s.id, { instruction: e.target.value })} />
                        {s.url && <p className="break-all text-meta text-muted">Page: {s.url}</p>}
                        {s.selectorHint && <p className="text-meta text-muted">Target: {s.selectorHint}</p>}
                        <TextArea label="Notes" rows={1} value={s.notes} onChange={(e) => editStep(s.id, { notes: e.target.value })} />
                      </div>
                      <div className="flex flex-col gap-1">
                        <IconBtn label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                          <ArrowUp className="size-4" />
                        </IconBtn>
                        <IconBtn label={`Move step ${i + 1} down`} disabled={i === current.steps.length - 1} onClick={() => move(i, 1)}>
                          <ArrowDown className="size-4" />
                        </IconBtn>
                        <IconBtn label={`Delete step ${i + 1}`} onClick={() => edit({ steps: current.steps.filter((x) => x.id !== s.id) })}>
                          <Trash2 className="size-4" />
                        </IconBtn>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
              <Button
                className="self-start"
                onClick={() => edit({ steps: [...current.steps, { id: crypto.randomUUID(), kind: 'manual', title: 'New step', instruction: '', url: '', selectorHint: '', timestamp: new Date().toISOString(), notes: '' }] })}
              >
                <Plus className="size-4" aria-hidden /> Add step
              </Button>
              {dirty && <Notice tone="info">You have unsaved changes.</Notice>}
            </Card>
          )}

          {current && <StepImage key={`${current.id}-${selectedStep}`} sop={current} stepId={selectedStep} onChange={(steps) => edit({ steps })} />}
        </div>
      )}
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this guide?"
        confirmLabel="Delete guide"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          if (current) void getSops().remove(current.id).then(() => { setCurrent(null); void reload(); });
        }}
      >
        Its steps and screenshots are deleted. Exported copies are not affected.
      </ConfirmDialog>
    </>
  );
}

function IconBtn({ label, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className="flex size-9 cursor-pointer items-center justify-center rounded-control border border-line hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40">
      {children}
    </button>
  );
}

/** Right column: the selected step's screenshot, with add (through redaction) and remove. */
function StepImage({ sop, stepId, onChange }: { sop: Sop; stepId: string | null; onChange: (steps: SopStep[]) => void }) {
  const step = sop.steps.find((s) => s.id === stepId) ?? null;
  const [url, setUrl] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const imageId = step?.imageId;
  useEffect(() => {
    let u: string | null = null;
    if (imageId)
      void getSops()
        .imageBytes(imageId)
        .then((b) => {
          u = URL.createObjectURL(new Blob([b], { type: 'image/png' }));
          setUrl(u);
        }, () => setUrl(null));
    else setUrl(null);
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [imageId]);
  const stepIndex = useMemo(() => sop.steps.findIndex((s) => s.id === stepId), [sop, stepId]);

  if (!step) return <Card className="p-6 text-meta text-muted">Select a step to see or add its screenshot.</Card>;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="text-section font-semibold">Step {stepIndex + 1} screenshot</h2>
      {url ? <img src={url} alt={`Screenshot for step ${stepIndex + 1}`} className="w-full rounded-control border border-line" /> : <p className="text-meta text-muted">No screenshot.</p>}
      <div className="flex flex-wrap gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg"
          className="hidden"
          aria-label="Screenshot image file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) setPending(URL.createObjectURL(f));
          }}
        />
        <Button onClick={() => fileRef.current?.click()}>
          <ImagePlus className="size-4" aria-hidden /> {url ? 'Replace' : 'Add image'}
        </Button>
        {url && (
          <Button onClick={() => onChange(sop.steps.map((s) => (s.id === step.id ? { ...s, imageId: undefined } : s)))}>
            <X className="size-4" aria-hidden /> Remove
          </Button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <p className="text-meta text-muted">Every image goes through redaction first; only the blacked-out copy is saved. Removing an image deletes it when you save.</p>
      {pending && (
        <RedactionEditor
          src={pending}
          initial={() => []}
          onCancel={() => {
            URL.revokeObjectURL(pending);
            setPending(null);
          }}
          onSave={(png) => {
            URL.revokeObjectURL(pending);
            setPending(null);
            void getSops()
              .addImage(sop.id, png)
              .then((id) => onChange(sop.steps.map((s) => (s.id === step.id ? { ...s, imageId: id } : s))), (e) => setError(errorText(e)));
          }}
        />
      )}
    </Card>
  );
}
