import { Clipboard, MessagesSquare, Send } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { loadValues } from '../modules/replyflow/context';
import { insertDraft } from '../modules/replyflow/insert';
import { render, unresolved, variableLabel, type Values } from '../modules/replyflow/template';
import { getReplyTemplates, REPLY_CATEGORIES, type ReplyTemplate } from '../modules/replyflow/templates';
import { logActivity } from '../repositories/activity';
import { getDb } from '../repositories/db';
import { getRepos, type Case } from '../repositories/repos';
import { readSelection } from '../state/selection';
import { errorText } from './FillPanel';
import { Button, EmptyState, Notice, SelectField, Spinner, TextArea, TextField } from './ui';

/**
 * Draft a message from a template for one client (spec §4.9). The parent keys
 * this by client, so switching clients throws the draft away. Changing the
 * case or template re-renders it too. Copy and Insert stay disabled while any
 * {{variable}} marker is left in the draft.
 */
export function ReplyComposer({
  clientId,
  initialCaseId,
  compact,
  templateId: fixedTemplateId,
  templates: givenTemplates,
}: {
  clientId: string | null;
  initialCaseId?: string | null;
  /** Side panel: shows Insert draft. */
  compact?: boolean;
  /** Workspace editor: preview this template (and its unsaved text). */
  templateId?: string;
  templates?: ReplyTemplate[];
}) {
  const [templates, setTemplates] = useState<ReplyTemplate[] | null>(givenTemplates ?? null);
  const [cases, setCases] = useState<Case[]>([]);
  const [caseId, setCaseId] = useState<string>(initialCaseId ?? '');
  const [templateId, setTemplateId] = useState<string>(fixedTemplateId ?? '');
  const [values, setValues] = useState<Values | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [status, setStatus] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (givenTemplates) setTemplates(givenTemplates);
    else void getReplyTemplates().list().then(setTemplates);
  }, [givenTemplates]);
  useEffect(() => {
    if (fixedTemplateId !== undefined) setTemplateId(fixedTemplateId);
  }, [fixedTemplateId]);

  useEffect(() => {
    if (!clientId) return;
    void getRepos()
      .listCases(clientId)
      .then((cs) => {
        setCases(cs);
        // Default: the open case with the nearest deadline.
        const open = cs.filter((c) => c.status !== 'closed').sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999'));
        setCaseId((cur) => (cur && cs.some((c) => c.id === cur) ? cur : (open[0]?.id ?? cs[0]?.id ?? '')));
      });
  }, [clientId]);

  useEffect(() => {
    if (!clientId) return;
    setValues(null);
    loadValues(clientId, caseId || null).then(
      (r) => setValues(r.values),
      (e) => setStatus({ tone: 'error', text: errorText(e) }),
    );
  }, [clientId, caseId]);

  const tpl = templates?.find((t) => t.id === templateId) ?? null;
  const rendered = useMemo(() => {
    if (!tpl || !values) return null;
    try {
      return { subject: render(tpl.subject, values), body: render(tpl.body, values) };
    } catch (e) {
      return { error: errorText(e) };
    }
  }, [tpl, values]);

  // Any change of client, case, template or template text replaces the draft.
  useEffect(() => {
    setStatus(null);
    if (rendered && !('error' in rendered)) {
      setSubject(rendered.subject.text);
      setBody(rendered.body.text);
    } else {
      setSubject('');
      setBody('');
    }
  }, [rendered]);

  if (!clientId) {
    return (
      <EmptyState icon={MessagesSquare} title="No client selected">
        Choose a client to draft a message with their details.
      </EmptyState>
    );
  }
  if (!templates) return <Spinner label="Loading templates" />;

  const left = [...unresolved(subject), ...unresolved(body)];
  const blocked = left.length > 0 || !body.trim();

  async function stillSameClient(): Promise<boolean> {
    const sel = await readSelection();
    if (sel.clientId !== clientId) {
      setStatus({ tone: 'error', text: 'The selected client changed. This draft was for another client; choose the template again.' });
      return false;
    }
    return true;
  }

  async function copy(what: 'body' | 'subject') {
    setStatus(null);
    if (compact && !(await stillSameClient())) return;
    try {
      await navigator.clipboard.writeText(what === 'body' ? body : subject);
      await logActivity(getDb(), 'replyflow', what === 'body' ? 'copy' : 'copy.subject', templateId);
      setStatus({ tone: 'success', text: what === 'body' ? 'Message copied. Paste it into your email or chat, check it, and send it yourself.' : 'Subject copied.' });
    } catch {
      setStatus({ tone: 'error', text: 'Chrome did not allow copying. Select the text and copy it by hand.' });
    }
  }

  async function insert() {
    setStatus(null);
    setBusy(true);
    try {
      if (!(await stillSameClient())) return;
      const r = await insertDraft(subject, body);
      await logActivity(getDb(), 'replyflow', 'insert', templateId, r.ok ? 'ok' : 'error');
      if (r.ok) {
        const where = r.adapter === 'gmail' ? 'Gmail' : 'WhatsApp Web';
        const subj = r.subject === 'kept' ? ' The existing subject was kept.' : '';
        setStatus({ tone: 'success', text: `Draft inserted in ${where}. Review it there and send it yourself; ARGES never sends.${subj}` });
      } else {
        setStatus({ tone: 'warning', text: `${r.message} Copy still works.` });
      }
    } catch (e) {
      setStatus({ tone: 'warning', text: `${errorText(e)}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {fixedTemplateId === undefined && (
        <SelectField label="Template" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
          <option value="">Choose a template…</option>
          {REPLY_CATEGORIES.map((c) => {
            const ts = templates.filter((t) => t.category === c.id);
            return ts.length ? (
              <optgroup key={c.id} label={c.label}>
                {ts.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </SelectField>
      )}
      <SelectField label="Case" value={caseId} onChange={(e) => setCaseId(e.target.value)}>
        <option value="">No case</option>
        {cases.map((c) => (
          <option key={c.id} value={c.id}>
            {c.data.institution}
            {c.data.title ? ` · ${c.data.title}` : ''}
          </option>
        ))}
      </SelectField>

      {!tpl ? (
        <p className="text-meta text-muted">Choose a template to see the draft.</p>
      ) : !rendered ? (
        <Spinner label="Preparing the draft" />
      ) : 'error' in rendered ? (
        <Notice tone="error" title="This template has an error">
          {rendered.error}
        </Notice>
      ) : (
        <>
          {left.length > 0 && (
            <Notice tone="warning" title="Fill in or remove before copying">
              <ul className="list-disc pl-5">
                {left.map((m) => (
                  <li key={m}>
                    {variableLabel(m.slice(2, -2))} <code className="text-meta">{m}</code>
                  </li>
                ))}
              </ul>
              Edit the draft below: type the value in place of the marker, or delete it.
            </Notice>
          )}
          <TextField label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <TextArea label="Message" value={body} rows={compact ? 12 : 14} onChange={(e) => setBody(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button variant={compact ? 'secondary' : 'primary'} onClick={() => void copy('body')} disabled={blocked}>
              <Clipboard className="size-4" aria-hidden /> Copy message
            </Button>
            <Button onClick={() => void copy('subject')} disabled={blocked || !subject.trim()}>
              Copy subject
            </Button>
            {compact && (
              <Button variant="primary" busy={busy} onClick={() => void insert()} disabled={blocked}>
                <Send className="size-4" aria-hidden /> Insert draft
              </Button>
            )}
          </div>
          {status && <Notice tone={status.tone}>{status.text}</Notice>}
          <p className="text-meta text-muted">
            {compact
              ? 'Insert draft puts the text into an open Gmail or WhatsApp Web compose box. It never sends. On other sites, use Copy.'
              : 'ARGES never sends messages. Copy the draft, or use the side panel’s Reply tab to insert it into Gmail or WhatsApp Web.'}{' '}
            The message text is not saved.
          </p>
        </>
      )}
    </div>
  );
}
