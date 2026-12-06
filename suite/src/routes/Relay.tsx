import { ExternalLink, Inbox, Link2, ListPlus, Mail, MessageSquareReply, Plus, RefreshCw, Trash2, Unlink } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import { errorText } from '../components/FillPanel';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Notice, PageHeader, SelectField, Spinner, TextArea, TextField, cx, formatDate, formatDateTime } from '../components/ui';
import { getRelay, normalizeServerUrl, originPattern, type RelayConnection } from '../modules/relay/connector';
import { gmailLink, parseMailDate } from '../modules/relay/gmail';
import { getMailItems, RETENTION_CHOICES, type MailItem } from '../modules/relay/mail';
import { matchClients, REASON_TEXT, type MatchResult } from '../modules/relay/match';
import { getRepos, type Case, type Client } from '../repositories/repos';
import { selectClient } from '../state/selection';
import { uuid } from '../lib/encoding';

type Msg = { tone: 'success' | 'warning' | 'error' | 'info'; text: string } | null;
const ALL = '__all__';

export function Relay() {
  const [items, setItems] = useState<MailItem[] | null>(null);
  const [conn, setConn] = useState<RelayConnection | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [cases, setCases] = useState<Case[]>([]);
  const [retention, setRetention] = useState(30);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [account, setAccount] = useState(ALL);
  const [accountQuery, setAccountQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [unlinkedOnly, setUnlinkedOnly] = useState(false);
  const [clientFilter, setClientFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const [showConnect, setShowConnect] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmBulk, setConfirmBulk] = useState(false);

  async function reload() {
    const mail = getMailItems();
    await mail.applyRetention();
    const [list, c, cs, ks, days] = await Promise.all([mail.list(), getRelay().read(), getRepos().listClients(), getRepos().listCases(), mail.retentionDays()]);
    setItems(list);
    setConn(c);
    setClients(cs);
    setCases(ks);
    setRetention(days);
  }

  async function refresh(quiet = false) {
    setBusy('sync');
    if (!quiet) setMsg(null);
    try {
      const r = await getRelay().sync();
      if (!quiet) setMsg({ tone: 'success', text: r.added ? `${r.added} new email${r.added === 1 ? '' : 's'} from Relay.` : 'Relay is up to date.' });
      if (r.more) setMsg({ tone: 'info', text: 'There is more on Relay. Refresh again to continue.' });
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
      await reload();
    }
  }

  useEffect(() => {
    void (async () => {
      await reload();
      const c = await getRelay().read();
      // Refresh on open when the last sync is older than five minutes.
      if (c?.status === 'connected' && (!c.lastSyncAt || Date.now() - Date.parse(c.lastSyncAt) > 5 * 60_000)) await refresh(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connected = conn?.status === 'connected';
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);

  const matches = useMemo(() => {
    const out = new Map<string, MatchResult>();
    if (!items) return out;
    const mc = clients.map((c) => ({ id: c.id, externalId: c.externalId, email: c.data.email, status: c.status }));
    const mk = cases.map((k) => ({ id: k.id, clientId: k.clientId, reference: k.data.reference }));
    for (const i of items) {
      if (i.linkState === 'linked') continue;
      out.set(i.id, matchClients({ accountEmail: i.accountEmail, fromEmail: i.fromEmail, toEmails: i.toEmails, subject: i.subject, text: `${i.snippet}\n${i.text}` }, mc, mk));
    }
    return out;
  }, [items, clients, cases]);

  // Left column: every mailbox ARGES has seen, plus the ones Relay lists.
  const accounts = useMemo(() => {
    const m = new Map<string, { email: string; name: string; total: number; unread: number; relay: boolean }>();
    for (const a of conn?.accounts ?? []) m.set(a.email, { email: a.email, name: a.name, total: 0, unread: 0, relay: true });
    for (const i of items ?? []) {
      const a = m.get(i.accountEmail) ?? { email: i.accountEmail, name: '', total: 0, unread: 0, relay: false };
      a.total++;
      if (i.source === 'relay' && !i.read && !i.handled) a.unread++;
      if (i.source === 'relay') a.relay = true;
      m.set(i.accountEmail, a);
    }
    const q = accountQuery.trim().toLowerCase();
    return [...m.values()].filter((a) => !q || a.email.includes(q) || a.name.toLowerCase().includes(q)).sort((a, b) => a.email.localeCompare(b.email));
  }, [items, conn, accountQuery]);

  const visible = (items ?? []).filter(
    (i) =>
      (account === ALL || i.accountEmail === account) &&
      (!unreadOnly || (!i.read && !i.handled)) &&
      (!unlinkedOnly || i.linkState !== 'linked') &&
      (!clientFilter || i.clientId === clientFilter),
  );
  const current = items?.find((i) => i.id === selected) ?? null;
  const singles = (items ?? []).filter((i) => i.linkState !== 'linked' && matches.get(i.id)?.state === 'single');

  async function act(label: string, f: () => Promise<unknown>, done?: string) {
    setBusy(label);
    setMsg(null);
    try {
      await f();
      if (done) setMsg({ tone: 'success', text: done });
      await reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    const out = await getRelay().disconnect();
    if (out) {
      try {
        await browser.permissions.remove({ origins: [originPattern(out.serverUrl)] });
      } catch {
        // Access that came with the build (test builds) cannot be removed; nothing else to do.
      }
    }
    setConfirmDisconnect(false);
    setSelected(null);
    setMsg({ tone: 'success', text: `Relay disconnected.${out?.removed ? ` ${out.removed} unlinked Relay email${out.removed === 1 ? ' was' : 's were'} removed from this computer.` : ''} Linked emails stay with their clients.` });
    await reload();
  }

  return (
    <>
      <PageHeader
        title="Relay"
        description="Agency email next to your clients. Save emails from Gmail with the side panel, add them by hand, or connect your own Relay server. Nothing is linked to a client until you confirm it."
        actions={
          <>
            {connected && (
              <Button busy={busy === 'sync'} onClick={() => void refresh()}>
                <RefreshCw className="size-4" aria-hidden /> Refresh
              </Button>
            )}
            <Button onClick={() => setShowManual(true)}>
              <Plus className="size-4" aria-hidden /> Add email by hand
            </Button>
          </>
        }
      />
      {!items ? (
        <Spinner label="Loading email" />
      ) : (
        <div className="flex flex-col gap-4">
          {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
          <ConnectionCard conn={conn} onConnect={() => setShowConnect(true)} onDisconnect={() => setConfirmDisconnect(true)} />
          {singles.length > 0 && (
            <Notice tone="info" title={`${singles.length} email${singles.length === 1 ? '' : 's'} with one clear client match`}>
              <div className="flex flex-wrap items-center gap-3">
                <span>Each matched by an email address, client ID or case reference. Review them, or link them all at once.</span>
                <Button onClick={() => setConfirmBulk(true)}>
                  <Link2 className="size-4" aria-hidden /> Review and link all
                </Button>
              </div>
            </Notice>
          )}

          <div className="grid gap-4 xl:grid-cols-[210px_minmax(0,1fr)_340px]">
            {/* Accounts */}
            <Card className="flex flex-col gap-2 p-3" as="div">
              <h2 className="text-section font-semibold">Mailboxes</h2>
              <input type="search" aria-label="Search mailboxes" placeholder="Search" value={accountQuery} onChange={(e) => setAccountQuery(e.target.value)} className="min-h-10 rounded-control border border-line bg-surface px-3" />
              <ul className="flex flex-col gap-1" aria-label="Mailboxes">
                <li>
                  <button type="button" aria-pressed={account === ALL} onClick={() => setAccount(ALL)} className={cx('w-full cursor-pointer rounded-control px-2 py-2 text-left', account === ALL ? 'bg-primary/10 font-semibold text-primary' : 'hover:bg-surface-2')}>
                    All mailboxes
                  </button>
                </li>
                {accounts.map((a) => (
                  <li key={a.email}>
                    <button
                      type="button"
                      aria-pressed={account === a.email}
                      onClick={() => setAccount(a.email)}
                      className={cx('flex w-full cursor-pointer items-center justify-between gap-2 rounded-control px-2 py-2 text-left', account === a.email ? 'bg-primary/10 font-semibold text-primary' : 'hover:bg-surface-2')}
                    >
                      <span className="min-w-0">
                        <span className="block truncate">{a.name || a.email}</span>
                        {a.name && <span className="block truncate text-meta text-muted">{a.email}</span>}
                      </span>
                      {/* Unread counts only while Relay is connected: no stale or false numbers. */}
                      {a.relay && connected ? (
                        a.unread > 0 && (
                          <Badge tone="info">
                            {a.unread}
                            <span className="sr-only"> unread</span>
                          </Badge>
                        )
                      ) : (
                        <span className="text-meta whitespace-nowrap text-muted">{a.total} saved</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {accounts.length === 0 && <p className="text-meta text-muted">No mailboxes yet.</p>}
            </Card>

            {/* Messages */}
            <Card className="flex min-w-0 flex-col" as="div">
              <div className="flex flex-wrap items-end gap-3 border-b border-line p-3">
                <SelectField label="Client" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} className="w-56">
                  <option value="">Any client</option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.externalId} · {c.data.displayName}
                    </option>
                  ))}
                </SelectField>
                <label className="flex min-h-10 items-center gap-2">
                  <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> Unread only
                </label>
                <label className="flex min-h-10 items-center gap-2">
                  <input type="checkbox" checked={unlinkedOnly} onChange={(e) => setUnlinkedOnly(e.target.checked)} /> Not linked
                </label>
                {conn?.lastSyncAt && <span className="ml-auto text-meta text-muted">Last Relay sync {formatDateTime(conn.lastSyncAt)}</span>}
              </div>
              {visible.length === 0 ? (
                <EmptyState icon={Inbox} title={items.length ? 'No email matches these filters' : 'No email saved yet'}>
                  {items.length ? 'Change the filters to see more.' : 'Open an email in Gmail, open the ARGES side panel and click Save email. Or connect your Relay server above.'}
                </EmptyState>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] text-body" aria-label="Emails">
                    <thead>
                      <tr className="border-b border-line text-left text-meta text-muted">
                        <th className="p-2">From</th>
                        <th className="p-2">Subject</th>
                        <th className="p-2">Date</th>
                        <th className="p-2">Client</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((i) => {
                        const c = i.clientId ? clientById.get(i.clientId) : undefined;
                        const m = matches.get(i.id);
                        const unread = !i.read && !i.handled;
                        return (
                          <tr
                            key={i.id}
                            data-mail={i.subject}
                            aria-selected={selected === i.id}
                            onClick={() => setSelected(i.id)}
                            className={cx('cursor-pointer border-b border-line align-top hover:bg-surface-2', selected === i.id && 'bg-primary/5', unread && 'font-semibold')}
                          >
                            <td className="max-w-36 truncate p-2" title={i.fromEmail}>{i.fromName || i.fromEmail || '—'}</td>
                            <td className="p-2">
                              <button type="button" className="cursor-pointer text-left hover:underline" onClick={() => setSelected(i.id)}>
                                {i.subject || '(no subject)'}
                              </button>
                              <div className="text-meta font-normal text-muted">{i.accountEmail}</div>
                            </td>
                            <td className="p-2 whitespace-nowrap text-meta">{formatDate(i.date || i.importedAt)}</td>
                            <td className="p-2">
                              {c ? (
                                <span className="whitespace-nowrap">{c.externalId}</span>
                              ) : m?.state === 'single' ? (
                                <Badge tone="info">Suggested</Badge>
                              ) : m?.state === 'ambiguous' ? (
                                <Badge tone="warning">{m.candidates.length} possible</Badge>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* Preview */}
            <Card className="flex flex-col gap-3 p-4" as="div">
              {!current ? (
                <EmptyState icon={Mail} title="Choose an email">
                  Its details, client suggestions and actions appear here.
                </EmptyState>
              ) : (
                <Preview
                  key={current.id}
                  item={current}
                  conn={conn}
                  clients={clients}
                  cases={cases}
                  match={matches.get(current.id) ?? null}
                  busy={busy}
                  act={act}
                  onDeleted={() => setSelected(null)}
                />
              )}
            </Card>
          </div>

          <Card className="flex flex-wrap items-end gap-4 p-4">
            <SelectField
              label="Remove emails not linked to a client after"
              value={String(retention)}
              onChange={(e) => void act('retention', () => getMailItems().setRetentionDays(Number(e.target.value)), 'Retention saved.')}
              className="w-72"
              hint="Linked emails stay until you unlink them or delete the client."
            >
              {RETENTION_CHOICES.map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </SelectField>
          </Card>
        </div>
      )}

      <ConnectDialog open={showConnect} conn={conn} onClose={() => setShowConnect(false)} onDone={async (t) => {
        setShowConnect(false);
        setMsg({ tone: 'success', text: t });
        await refresh(true);
      }} />
      <ManualDialog open={showManual} onClose={() => setShowManual(false)} onSaved={async (id) => {
        setShowManual(false);
        await reload();
        setSelected(id);
        setMsg({ tone: 'success', text: 'Email saved.' });
      }} />
      <ConfirmDialog
        open={confirmDisconnect}
        title="Disconnect Relay?"
        confirmLabel="Disconnect"
        danger
        onCancel={() => setConfirmDisconnect(false)}
        onConfirm={() => void disconnect()}
      >
        <p>ARGES forgets the Relay sign-in, gives back its access to the server and removes Relay emails that are not linked to a client from this computer.</p>
        <p>Emails linked to clients stay. Nothing is deleted on the Relay server.</p>
        <p className="text-meta text-muted">Relay sign-ins cannot be cancelled one by one. To stop every copy, change ADMIN_PASSWORD on the server.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmBulk}
        title={`Link ${singles.length} email${singles.length === 1 ? '' : 's'}?`}
        confirmLabel="Link all"
        busy={busy === 'bulk'}
        onCancel={() => setConfirmBulk(false)}
        onConfirm={() =>
          void act(
            'bulk',
            async () => {
              for (const i of singles) {
                const c = matches.get(i.id)!.candidates[0]!;
                await getMailItems().link(i.id, c.clientId, c.caseId);
              }
              setConfirmBulk(false);
            },
            `Linked ${singles.length} email${singles.length === 1 ? '' : 's'}.`,
          )
        }
      >
        <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto" aria-label="Emails to link">
          {singles.map((i) => {
            const c = clientById.get(matches.get(i.id)!.candidates[0]!.clientId);
            return (
              <li key={i.id} className="text-body">
                <span className="font-medium">{i.subject || '(no subject)'}</span> → {c ? `${c.externalId} · ${c.data.displayName}` : '?'}
                <span className="text-meta text-muted"> ({matches.get(i.id)!.candidates[0]!.reasons.map((r) => REASON_TEXT[r]).join(', ')})</span>
              </li>
            );
          })}
        </ul>
        <p className="text-meta text-muted">Emails with more than one possible client are not included; choose those one by one.</p>
      </ConfirmDialog>
    </>
  );
}

function ConnectionCard({ conn, onConnect, onDisconnect }: { conn: RelayConnection | null; onConnect: () => void; onDisconnect: () => void }) {
  if (!conn)
    return (
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <div className="font-semibold">Relay server: not connected</div>
          <p className="text-meta text-muted">Optional. If your agency runs Relay, connect it to see every forwarded mailbox here. Without it, save emails from Gmail one at a time.</p>
        </div>
        <Button variant="primary" onClick={onConnect}>
          Connect Relay
        </Button>
      </Card>
    );
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div>
        <div className="flex items-center gap-2 font-semibold">
          Relay server: {new URL(conn.serverUrl).host}
          {conn.status === 'connected' ? <Badge tone="success">Connected</Badge> : <Badge tone="error">Sign in again</Badge>}
        </div>
        <p className="text-meta text-muted">
          {conn.status === 'connected'
            ? conn.lastSyncAt
              ? `Last successful sync ${formatDateTime(conn.lastSyncAt)}.`
              : 'Not synced yet.'
            : 'Relay refused the saved sign-in (the password may have changed). Counts are hidden until you sign in again.'}
        </p>
      </div>
      <div className="flex gap-2">
        {conn.status !== 'connected' && (
          <Button variant="primary" onClick={onConnect}>
            Sign in again
          </Button>
        )}
        <Button onClick={onDisconnect}>Disconnect</Button>
      </div>
    </Card>
  );
}

function ConnectDialog({ open, conn, onClose, onDone }: { open: boolean; conn: RelayConnection | null; onClose: () => void; onDone: (text: string) => void }) {
  const [url, setUrl] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setUrl(conn?.serverUrl ?? '');
      setPassword('');
      setError(null);
    }
  }, [open, conn]);

  async function connect() {
    setError(null);
    let server: string;
    try {
      server = normalizeServerUrl(url);
    } catch (e) {
      setError(errorText(e));
      return;
    }
    // Ask Chrome for access to this one server, during the click.
    const granted = await browser.permissions.request({ origins: [originPattern(server)] }).catch(() => false);
    if (!granted) {
      setError('ARGES needs permission to reach this server. Click Connect again and choose Allow.');
      return;
    }
    setBusy(true);
    try {
      await getRelay().connect(server, password);
      setPassword('');
      onDone(`Connected to ${new URL(server).host}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={conn ? 'Sign in to Relay' : 'Connect your Relay server'} onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <p className="text-body text-muted">Use the address and password of your agency's Relay dashboard. The password goes to that server only and is not saved; ARGES keeps the sign-in it returns, encrypted.</p>
        <TextField label="Server address" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="relay.example.com" autoComplete="url" required />
        <TextField label="Relay password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy}>
            Connect
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ManualDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: (id: string) => void }) {
  const blank = { account: '', from: '', subject: '', date: '', link: '', text: '' };
  const [f, setF] = useState(blank);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setF(blank);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function save() {
    setError(null);
    // A Gmail link carries the message id (…#inbox/18c0a1…); otherwise the email gets its own id.
    const m = f.link.match(/#[a-z]+\/([0-9a-f]{6,32})\b/i);
    const fromEmail = f.from.match(/[^\s<>]+@[^\s<>]+/)?.[0] ?? '';
    try {
      const r = await getMailItems().upsert(
        {
          accountEmail: f.account,
          messageId: m ? m[1]! : `manual-${uuid()}`,
          fromName: f.from.replace(/<[^>]*>/, '').replace(fromEmail, '').trim(),
          fromEmail,
          subject: f.subject,
          date: parseMailDate(f.date),
          text: f.text,
          saveText: !!f.text.trim(),
        },
        'manual',
      );
      onSaved(r.id);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Modal open={open} title="Add an email by hand" onClose={onClose} wide>
      <form
        className="grid gap-3 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <TextField label="Mailbox it arrived in" type="email" value={f.account} onChange={(e) => setF({ ...f, account: e.target.value })} required placeholder="office@agency.example" />
        <TextField label="From" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} placeholder="Name <sender@example.com>" />
        <TextField label="Subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} className="md:col-span-2" />
        <TextField label="Date" type="datetime-local" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        <TextField label="Gmail link (optional)" value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} hint="Paste it to open the email later and to avoid saving it twice." />
        <TextArea label="Message text (optional, saved encrypted)" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} className="md:col-span-2" rows={5} />
        {error && (
          <div className="md:col-span-2">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
        <div className="flex justify-end gap-2 md:col-span-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            Save email
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Preview({
  item,
  conn,
  clients,
  cases,
  match,
  busy,
  act,
  onDeleted,
}: {
  item: MailItem;
  conn: RelayConnection | null;
  clients: Client[];
  cases: Case[];
  match: MatchResult | null;
  busy: string | null;
  act: (label: string, f: () => Promise<unknown>, done?: string) => Promise<void>;
  onDeleted: () => void;
}) {
  const first = match?.state === 'single' ? match.candidates[0]! : null;
  const [clientId, setClientId] = useState(item.clientId || first?.clientId || '');
  const [caseId, setCaseId] = useState(item.caseId || first?.caseId || '');
  const [fetched, setFetched] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const linked = item.linkState === 'linked';
  const client = clients.find((c) => c.id === (linked ? item.clientId : clientId));
  const clientCases = cases.filter((k) => k.clientId === clientId);
  const link = gmailLink(item.accountEmail, item.messageId);
  const fromRelay = !!item.relayId && conn?.status === 'connected';
  const text = item.text || fetched || '';

  return (
    <div className="flex flex-col gap-3" aria-label="Email preview">
      <div>
        <h2 className="text-section font-semibold">{item.subject || '(no subject)'}</h2>
        <p className="text-meta text-muted">
          From {item.fromName ? `${item.fromName} <${item.fromEmail}>` : item.fromEmail || 'unknown'} · to mailbox {item.accountEmail}
        </p>
        <p className="text-meta text-muted">
          {formatDateTime(item.date || item.importedAt)} · {item.source === 'relay' ? 'from Relay' : item.source === 'gmail' ? 'saved from Gmail' : 'added by hand'}
          {item.handled && ' · handled'}
        </p>
      </div>

      {/* Linking */}
      {linked ? (
        <Notice tone="success" title="Linked">
          {client ? `${client.externalId} · ${client.data.displayName}` : 'Client'}
          {item.caseId && cases.find((k) => k.id === item.caseId) ? ` · ${cases.find((k) => k.id === item.caseId)!.data.institution}` : ''}
        </Notice>
      ) : (
        <div className="flex flex-col gap-2 rounded-control border border-line p-3">
          {match?.state === 'single' && (
            <p className="text-meta">
              Suggested because the {match.candidates[0]!.reasons.map((r) => REASON_TEXT[r]).join(' and ')}. Check it, then link.
            </p>
          )}
          {match?.state === 'ambiguous' && (
            <Notice tone="warning" title="More than one client fits">
              <ul aria-label="Possible clients">
                {match.candidates.map((c) => {
                  const cl = clients.find((x) => x.id === c.clientId);
                  return (
                    <li key={c.clientId}>
                      <button type="button" className="cursor-pointer underline" onClick={() => {
                        setClientId(c.clientId);
                        setCaseId(c.caseId);
                      }}>
                        {cl ? `${cl.externalId} · ${cl.data.displayName}` : c.clientId}
                      </button>{' '}
                      <span className="text-meta">({c.reasons.map((r) => REASON_TEXT[r]).join(', ')})</span>
                    </li>
                  );
                })}
              </ul>
              Choose the right one.
            </Notice>
          )}
          <SelectField label="Client" value={clientId} onChange={(e) => {
            setClientId(e.target.value);
            setCaseId('');
          }}>
            <option value="">Choose a client</option>
            {clients.filter((c) => c.status !== 'archived').map((c) => (
              <option key={c.id} value={c.id}>
                {c.externalId} · {c.data.displayName}
              </option>
            ))}
          </SelectField>
          {clientCases.length > 0 && (
            <SelectField label="Case (optional)" value={caseId} onChange={(e) => setCaseId(e.target.value)}>
              <option value="">No case</option>
              {clientCases.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.data.institution}
                  {k.data.reference ? ` · ${k.data.reference}` : ''}
                </option>
              ))}
            </SelectField>
          )}
          <Button variant="primary" disabled={!clientId} busy={busy === 'link'} onClick={() => void act('link', () => getMailItems().link(item.id, clientId, caseId), 'Email linked.')}>
            <Link2 className="size-4" aria-hidden /> Link to client
          </Button>
        </div>
      )}

      {/* Text */}
      <div className="flex flex-col gap-2">
        {text ? (
          <pre className="max-h-72 overflow-y-auto rounded-control bg-surface-2 p-3 font-sans text-body whitespace-pre-wrap" aria-label="Message text">
            {text}
          </pre>
        ) : (
          <p className="text-body text-muted">{item.snippet || 'No text saved for this email.'}</p>
        )}
        <div className="flex flex-wrap gap-2">
          {!item.text && fromRelay && fetched === null && (
            <Button busy={busy === 'fetch'} onClick={() => void act('fetch', async () => setFetched(await getRelay().fetchText(item.relayId)))}>
              Show full text
            </Button>
          )}
          {!item.text && fetched && (
            <Button onClick={() => void act('save-text', () => getMailItems().saveText(item.id, fetched), 'Text saved with this email.')}>Keep this text</Button>
          )}
          {item.text && (
            <Button onClick={() => void act('clear-text', () => getMailItems().clearText(item.id), 'Saved text removed.')}>Remove saved text</Button>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap gap-2 border-t border-line pt-3">
        {link && (
          <a className="inline-flex min-h-10 items-center gap-2 rounded-control border border-line px-4 hover:bg-surface-2" href={link} target="_blank" rel="noopener noreferrer" title={`Opens Gmail as ${item.accountEmail}`}>
            <ExternalLink className="size-4" aria-hidden /> Open in Gmail
          </a>
        )}
        {linked && (
          <>
            <Button
              busy={busy === 'task'}
              onClick={() =>
                void act(
                  'task',
                  () => getRepos().createTask({ clientId: item.clientId, caseId: item.caseId, data: { title: `Reply: ${item.subject || 'email'}`.slice(0, 500), notes: `Email from ${item.fromEmail || 'unknown'} to ${item.accountEmail}` } }),
                  'Task created.',
                )
              }
            >
              <ListPlus className="size-4" aria-hidden /> Create task
            </Button>
            <Button
              onClick={() =>
                void (async () => {
                  await selectClient(item.clientId, item.caseId || null);
                  window.location.hash = '/replyflow';
                })()
              }
            >
              <MessageSquareReply className="size-4" aria-hidden /> Draft reply
            </Button>
            <Button onClick={() => void act('unlink', () => getMailItems().unlink(item.id), 'Link removed.')}>
              <Unlink className="size-4" aria-hidden /> Unlink
            </Button>
          </>
        )}
        {fromRelay && (
          <Button busy={busy === 'handled'} onClick={() => void act('handled', () => getRelay().markHandled(item.id, !item.handled), item.handled ? 'Marked as not handled on Relay.' : 'Marked as handled on Relay.')}>
            {item.handled ? 'Mark not handled' : 'Mark handled'}
          </Button>
        )}
        <Button variant="danger" onClick={() => setConfirmDelete(true)} aria-label="Delete this email from ARGES">
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this email from ARGES?"
        confirmLabel="Delete"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() =>
          void act('delete', async () => {
            await getMailItems().remove(item.id);
            setConfirmDelete(false);
            onDeleted();
          }, 'Email deleted from ARGES. It is still in the mailbox.')
        }
      >
        <p>Only the copy in ARGES is deleted. The email stays in Gmail{item.source === 'relay' ? ' and on Relay, and Relay may send it again if it changes' : ''}.</p>
      </ConfirmDialog>
    </div>
  );
}
