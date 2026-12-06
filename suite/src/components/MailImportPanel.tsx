import { Mail } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { parseMailDate, readOpenEmail, type PageRead } from '../modules/relay/gmail';
import { getMailItems } from '../modules/relay/mail';
import { matchClients, REASON_TEXT } from '../modules/relay/match';
import { getRepos, type Case, type Client } from '../repositories/repos';
import { errorText } from './FillPanel';
import { openWorkspace } from './VaultGate';
import { Button, Notice, Spinner } from './ui';

type Read = Extract<PageRead, { ok: true }>;

/**
 * Side panel "Save email" (spec §4.1 standalone mode). Reads the Gmail
 * conversation open in this tab when asked, shows what it found, and saves
 * only the messages the employee ticks. Text is kept only when asked. A
 * client link is made only when the employee ticks it.
 */
export function MailImportPanel({ clientId, onClose }: { clientId: string | null; onClose: () => void }) {
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [keepText, setKeepText] = useState(false);
  const [linkTo, setLinkTo] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [cases, setCases] = useState<Case[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function readPage() {
    setLoading(true);
    setError(null);
    setDone(null);
    setRead(null);
    try {
      const r = await readOpenEmail();
      if (!r.ok) setError(r.message);
      else {
        setRead(r);
        // The last open message is usually the one being read.
        setPicked(new Set([r.messages[r.messages.length - 1]!.messageId]));
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void readPage();
    void Promise.all([getRepos().listClients(), getRepos().listCases()]).then(([c, k]) => {
      setClients(c);
      setCases(k);
    });
  }, []);

  const selectedClient = clients.find((c) => c.id === clientId) ?? null;
  const suggestion = useMemo(() => {
    if (!read) return null;
    const mc = clients.map((c) => ({ id: c.id, externalId: c.externalId, email: c.data.email, status: c.status }));
    const mk = cases.map((k) => ({ id: k.id, clientId: k.clientId, reference: k.data.reference }));
    const msgs = read.messages.filter((m) => picked.has(m.messageId));
    return matchClients(
      {
        accountEmail: read.accountEmail,
        fromEmail: msgs[0]?.fromEmail ?? '',
        toEmails: msgs.flatMap((m) => m.toEmails),
        subject: read.subject,
        text: msgs.map((m) => m.body).join('\n'),
      },
      mc,
      mk,
    );
  }, [read, picked, clients, cases]);

  async function save() {
    if (!read) return;
    setBusy(true);
    setError(null);
    try {
      let added = 0;
      let updated = 0;
      for (const m of read.messages.filter((x) => picked.has(x.messageId))) {
        const r = await getMailItems().upsert(
          {
            accountEmail: read.accountEmail,
            messageId: m.messageId,
            threadId: m.threadId,
            fromName: m.fromName,
            fromEmail: m.fromEmail,
            toEmails: m.toEmails,
            subject: read.subject,
            date: parseMailDate(m.date),
            text: m.body,
            saveText: keepText,
            read: true,
          },
          'gmail',
        );
        if (r.status === 'added') added++;
        else updated++;
        if (linkTo && selectedClient) {
          const cand = suggestion?.candidates.find((c) => c.clientId === selectedClient.id);
          await getMailItems().link(r.id, selectedClient.id, cand?.caseId ?? '');
        }
      }
      setDone(
        [added && `${added} saved`, updated && `${updated} already saved (updated, not duplicated)`].filter(Boolean).join(', ') +
          (linkTo && selectedClient ? ` and linked to ${selectedClient.externalId}.` : '. Link it to a client on the Relay page.'),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3" aria-label="Save email">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-section font-semibold">
          <Mail className="size-4" aria-hidden /> Save email
        </h2>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {loading && <Spinner label="Reading the open email" />}
      {error && (
        <Notice tone="error">
          {error}
          <div className="mt-2">
            <Button onClick={() => void readPage()}>Try again</Button>
          </div>
        </Notice>
      )}
      {read && (
        <>
          <div className="text-body">
            <div className="font-semibold">{read.subject || '(no subject)'}</div>
            <div className="text-meta text-muted">Mailbox: {read.accountEmail}</div>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-body font-medium">Messages to save</legend>
            {read.messages.map((m) => (
              <label key={m.messageId} className="flex items-start gap-2 rounded-control border border-line p-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={picked.has(m.messageId)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(m.messageId);
                    else next.delete(m.messageId);
                    setPicked(next);
                  }}
                />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{m.fromName || m.fromEmail}</span>
                  <span className="block text-meta text-muted">{m.date}</span>
                  <span className="line-clamp-2 text-meta">{m.body.slice(0, 200)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={keepText} onChange={(e) => setKeepText(e.target.checked)} />
            <span>
              Keep the message text <span className="block text-meta text-muted">Off: only sender, subject, date and a link are saved.</span>
            </span>
          </label>
          {suggestion && suggestion.state !== 'none' && (
            <p className="text-meta">
              {suggestion.state === 'single'
                ? `Looks like ${clients.find((c) => c.id === suggestion.candidates[0]!.clientId)?.externalId ?? 'a client'} (${suggestion.candidates[0]!.reasons.map((r) => REASON_TEXT[r]).join(', ')}).`
                : `${suggestion.candidates.length} clients could fit. Choose on the Relay page.`}
            </p>
          )}
          {selectedClient && (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={linkTo} onChange={(e) => setLinkTo(e.target.checked)} />
              <span>
                Link to {selectedClient.externalId} · {selectedClient.data.displayName}
              </span>
            </label>
          )}
          <Button variant="primary" busy={busy} disabled={!picked.size} onClick={() => void save()}>
            Save {picked.size} email{picked.size === 1 ? '' : 's'}
          </Button>
          {done && (
            <Notice tone="success">
              {done}
              <div className="mt-2">
                <Button onClick={() => void openWorkspace('/relay')}>Open Relay</Button>
              </div>
            </Notice>
          )}
        </>
      )}
    </div>
  );
}
