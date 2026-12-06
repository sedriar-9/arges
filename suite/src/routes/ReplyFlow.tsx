import { History, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ClientPicker } from '../components/ClientPicker';
import { ReplyComposer } from '../components/ReplyComposer';
import { errorText } from '../components/FillPanel';
import { Button, Card, ConfirmDialog, Notice, PageHeader, SelectField, Spinner, TextArea, TextField, cx, formatDateTime } from '../components/ui';
import { parse, VARIABLES } from '../modules/replyflow/template';
import { getReplyTemplates, readReplySettings, REPLY_CATEGORIES, saveReplySettings, type ReplyCategory, type ReplyTemplate } from '../modules/replyflow/templates';
import { useSelection } from '../state/selection';

const NEW_ID = '__new__';

interface Draft {
  id: string;
  title: string;
  category: ReplyCategory;
  subject: string;
  body: string;
}

const toDraft = (t: ReplyTemplate): Draft => ({ id: t.id, title: t.title, category: t.category, subject: t.subject, body: t.body });

export function ReplyFlow() {
  const [sel, setSel] = useSelection();
  const [templates, setTemplates] = useState<ReplyTemplate[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  async function reload(selectId?: string) {
    const ts = await getReplyTemplates().list();
    setTemplates(ts);
    const pick = ts.find((t) => t.id === (selectId ?? draft?.id)) ?? ts[0];
    if (pick && (!draft || selectId || draft.id !== NEW_ID)) setDraft(toDraft(pick));
  }
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = templates?.find((t) => t.id === draft?.id) ?? null;
  const dirty = !!draft && (!current || draft.title !== current.title || draft.category !== current.category || draft.subject !== current.subject || draft.body !== current.body);

  const parseError = useMemo(() => {
    if (!draft) return null;
    try {
      parse(draft.subject);
      parse(draft.body);
      return null;
    } catch (e) {
      return errorText(e);
    }
  }, [draft]);

  // The preview renders the text being edited, saved or not.
  const previewTemplates = useMemo<ReplyTemplate[] | undefined>(() => {
    if (!draft || parseError) return undefined;
    return [{ ...(current ?? { version: 0, updatedAt: '', history: [] }), ...draft }];
  }, [draft, current, parseError]);

  async function save() {
    if (!draft) return;
    setError(null);
    setSaved(null);
    try {
      const t = await getReplyTemplates().save({ ...draft, id: draft.id === NEW_ID ? undefined : draft.id });
      await reload(t.id);
      setSaved(`Saved as version ${t.version}.`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  function insertVariable(name: string) {
    if (!draft) return;
    const el = bodyRef.current;
    const tag = `{{${name}}}`;
    const at = el ? el.selectionStart : draft.body.length;
    const end = el ? el.selectionEnd : at;
    setDraft({ ...draft, body: draft.body.slice(0, at) + tag + draft.body.slice(end) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + tag.length, at + tag.length);
    });
  }

  function choose(id: string) {
    if (dirty && !window.confirm('Discard the unsaved changes to this template?')) return;
    setSaved(null);
    setError(null);
    if (id === NEW_ID) setDraft({ id: NEW_ID, title: '', category: 'follow_up', subject: '', body: 'Dear {{client.givenName}},\n\n\n\nKind regards,\n{{agent.name}}\n{{agency.name}}' });
    else {
      const t = templates?.find((x) => x.id === id);
      if (t) setDraft(toDraft(t));
    }
  }

  return (
    <>
      <PageHeader
        title="ReplyFlow"
        description="Message templates filled with a client's case details. You review every draft and send it yourself; ARGES never sends."
      />
      {!templates ? (
        <Spinner label="Loading templates" />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[240px_minmax(0,1fr)_minmax(0,400px)]">
          <Card className="flex flex-col gap-3 p-4">
            <Button onClick={() => choose(NEW_ID)}>
              <Plus className="size-4" aria-hidden /> New template
            </Button>
            <nav aria-label="Templates" className="flex flex-col gap-3">
              {REPLY_CATEGORIES.map((c) => {
                const ts = templates.filter((t) => t.category === c.id);
                if (!ts.length) return null;
                return (
                  <div key={c.id}>
                    <h3 className="mb-1 text-meta font-semibold uppercase tracking-wide text-muted">{c.label}</h3>
                    <ul className="flex flex-col">
                      {ts.map((t) => (
                        <li key={t.id}>
                          <button
                            type="button"
                            onClick={() => choose(t.id)}
                            aria-current={draft?.id === t.id || undefined}
                            className={cx('w-full cursor-pointer rounded-control px-2 py-2 text-left text-body hover:bg-surface-2', draft?.id === t.id && 'bg-surface-2 font-semibold text-primary')}
                          >
                            {t.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </nav>
          </Card>

          <Card className="flex flex-col gap-4 p-6">
            {!draft ? (
              <p className="text-muted">Choose a template or create a new one.</p>
            ) : (
              <>
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
                  <TextField label="Template title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                  <SelectField label="Category" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as ReplyCategory })}>
                    {REPLY_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </SelectField>
                </div>
                <TextField label="Subject" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} hint="Used for email. WhatsApp ignores it." />
                <TextArea ref={bodyRef} label="Message template" rows={14} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} className="font-mono" />
                <details>
                  <summary className="cursor-pointer text-body font-medium">Insert a variable</summary>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {VARIABLES.map((v) => (
                      <button key={v.name} type="button" onClick={() => insertVariable(v.name)} className="cursor-pointer rounded-control border border-line px-2 py-1 text-meta hover:bg-surface-2" title={`{{${v.name}}}`}>
                        {v.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-meta text-muted">
                    Show a part only when a value exists: <code>{'{{#if case.deadline}}…{{/if}}'}</code>. Nothing else is allowed in templates: no code, HTML or formulas.
                  </p>
                </details>
                {parseError && <Notice tone="error">{parseError}</Notice>}
                {error && <Notice tone="error">{error}</Notice>}
                {saved && !dirty && <Notice tone="success">{saved}</Notice>}
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="primary" onClick={() => void save()} disabled={!dirty || !!parseError}>
                    Save template
                  </Button>
                  {current && (
                    <Button variant="danger" onClick={() => setConfirmDelete(true)}>
                      <Trash2 className="size-4" aria-hidden /> Delete
                    </Button>
                  )}
                  {current && <span className="text-meta text-muted">Version {current.version} · saved {formatDateTime(current.updatedAt)}</span>}
                </div>
                {current && current.history.length > 0 && (
                  <details>
                    <summary className="flex cursor-pointer items-center gap-1 text-body font-medium">
                      <History className="size-4" aria-hidden /> Earlier versions ({current.history.length})
                    </summary>
                    <ul className="mt-2 flex flex-col gap-2">
                      {current.history.map((h) => (
                        <li key={h.version} className="flex items-center justify-between gap-2 rounded-control border border-line p-2">
                          <span className="text-meta">
                            Version {h.version} · {formatDateTime(h.savedAt)}
                          </span>
                          <Button
                            onClick={() =>
                              void getReplyTemplates()
                                .restoreVersion(current.id, h.version)
                                .then((t) => reload(t.id))
                            }
                          >
                            Restore
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            )}
          </Card>

          <div className="flex flex-col gap-4">
            <Card className="flex flex-col gap-3 p-4">
              <h2 className="text-section font-semibold">Preview for a client</h2>
              <ClientPicker value={sel.clientId} onChange={(id) => void setSel(id)} label="Client" />
              {draft && draft.id !== NEW_ID && !parseError ? (
                <ReplyComposer key={`${sel.clientId ?? 'none'}`} clientId={sel.clientId} templateId={draft.id} templates={previewTemplates} />
              ) : draft?.id === NEW_ID && previewTemplates ? (
                <ReplyComposer key={`${sel.clientId ?? 'none'}-new`} clientId={sel.clientId} templateId={NEW_ID} templates={previewTemplates} />
              ) : (
                <p className="text-meta text-muted">Fix the template to see a preview.</p>
              )}
            </Card>
            <AgencyDetails />
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this template?"
        confirmLabel="Delete template"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={async () => {
          setConfirmDelete(false);
          if (current) {
            await getReplyTemplates().remove(current.id);
            setDraft(null);
            await reload();
          }
        }}
      >
        Drafts already sent are not affected. Its earlier versions are deleted too.
      </ConfirmDialog>
    </>
  );
}

function AgencyDetails() {
  const [agencyName, setAgency] = useState('');
  const [agentName, setAgent] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    void readReplySettings().then((s) => {
      setAgency(s.agencyName);
      setAgent(s.agentName);
    });
  }, []);
  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="text-section font-semibold">Signature details</h2>
      <TextField label="Agency name" value={agencyName} onChange={(e) => setAgency(e.target.value)} />
      <TextField label="Your name" value={agentName} onChange={(e) => setAgent(e.target.value)} />
      <div className="flex items-center gap-2">
        <Button
          onClick={() =>
            void saveReplySettings({ agencyName, agentName }).then(() => {
              setMsg('Saved.');
              setTimeout(() => setMsg(null), 2000);
            })
          }
        >
          Save details
        </Button>
        {msg && <span className="text-meta text-success">{msg}</span>}
      </div>
      <p className="text-meta text-muted">Used for {'{{agency.name}}'} and {'{{agent.name}}'}. Stored on this computer without encryption, like other preferences.</p>
    </Card>
  );
}
