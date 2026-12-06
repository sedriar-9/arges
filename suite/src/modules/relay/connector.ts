/**
 * Optional connector to an existing Relay server (spec §4.1). Relay is the
 * agency's own server (server/ in this repository): Gmail mailboxes forward
 * message metadata to it, and it serves them with cursor pagination.
 *
 * API contract used here (all JSON, `{ ok, ... }` or `{ ok: false, error }`):
 *   POST /api/login  { password }              -> { token }
 *   GET  /api/sync?cursor=<n>&limit=<n>        -> { items, cursor, more, accounts }
 *   GET  /api/mail?id=<relay id>               -> { body, to }
 *   POST /api/mail  { id, handled }            -> {}
 * Requests carry `Authorization: Bearer <token>`.
 *
 * Connecting is explicit: the employee types the server address and the
 * Relay password once. The password is sent to that server only and never
 * stored; the token it returns is sealed in the vault. ARGES asks Chrome for
 * access to that one server and gives it back on disconnect. Message text is
 * fetched only when the employee opens a message, and kept only if they save
 * it. Relay tokens are signed by the server and cannot be revoked one by
 * one: to cut off every copy, change ADMIN_PASSWORD on the server.
 */
import { z } from 'zod';
import { nowIso } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb } from '../../repositories/db';
import { seal, unseal } from '../../repositories/sealed';
import type { SealedBox } from '../../security/crypto';
import { getVault, type Vault } from '../../security/vault';
import { getMailItems, type MailItems } from './mail';

export interface RelayAccount {
  email: string;
  name: string;
  enabled: boolean;
}

export interface RelayConnection {
  serverUrl: string;
  token: string;
  cursor: number;
  connectedAt: string;
  lastSyncAt: string;
  /** 'signed-out' after the server refused the token (password changed, token expired). */
  status: 'connected' | 'signed-out';
  accounts: RelayAccount[];
}

export type RelayErrorCode = 'BAD_URL' | 'UNREACHABLE' | 'WRONG_PASSWORD' | 'SIGNED_OUT' | 'NOT_RELAY' | 'SERVER' | 'NOT_CONNECTED';
export class RelayError extends Error {
  constructor(
    public code: RelayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RelayError';
  }
}

const KEY = 'relay.connection';
const PAGE = 400;
const MAX_PAGES = 25;

/** Accepts "relay.example.com" or a full address; returns the origin. HTTPS only, except this computer. */
export function normalizeServerUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new RelayError('BAD_URL', 'Enter your Relay server address.');
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new RelayError('BAD_URL', 'That is not a web address.');
  }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new RelayError('BAD_URL', 'Use an https:// address.');
  if (u.username || u.password) throw new RelayError('BAD_URL', 'Leave the user name and password out of the address.');
  return u.origin;
}

export const originPattern = (serverUrl: string) => `${serverUrl}/*`;

const ItemSchema = z.object({
  id: z.string().min(1).max(400),
  account: z.string().max(320),
  msg_id: z.string().max(64),
  thread_id: z.string().max(64).optional().default(''),
  ts: z.number(),
  from_name: z.string().max(300).optional().default(''),
  from_email: z.string().max(320).optional().default(''),
  subject: z.string().max(1000).optional().default(''),
  snippet: z.string().max(2000).optional().default(''),
  spam: z.boolean().optional().default(false),
  priority: z.string().max(20).optional().default(''),
  read: z.boolean().optional().default(false),
  handled: z.boolean().optional().default(false),
});
const SyncSchema = z.object({
  items: z.array(z.unknown()).max(1000),
  cursor: z.number().int().nonnegative(),
  more: z.boolean(),
  accounts: z
    .array(z.object({ email: z.string().max(320), name: z.string().max(200).nullish(), auto_name: z.string().max(200).nullish(), enabled: z.boolean().optional() }))
    .max(5000)
    .optional()
    .default([]),
});

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class RelayConnector {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
    private readonly mail: () => MailItems = getMailItems,
    private readonly fetchFn: FetchFn = (i, init) => fetch(i, init),
  ) {}

  async read(): Promise<RelayConnection | null> {
    const row = await this.db().settings.get(KEY);
    const box = (row?.value as { sealed?: SealedBox } | undefined)?.sealed;
    if (!box) return null;
    return unseal<RelayConnection>(await this.vault().getKey(), 'settings', KEY, box);
  }

  private async save(c: RelayConnection) {
    await this.db().settings.put({ key: KEY, value: { sealed: await seal(await this.vault().getKey(), 'settings', KEY, c) } });
  }

  private async call(serverUrl: string, path: string, init: RequestInit & { token?: string } = {}): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init.body) headers['Content-Type'] = 'application/json';
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    let res: Response;
    try {
      res = await this.fetchFn(`${serverUrl}${path}`, { method: init.method ?? 'GET', body: init.body, headers, credentials: 'omit', cache: 'no-store', redirect: 'error' });
    } catch {
      throw new RelayError('UNREACHABLE', 'ARGES could not reach the Relay server. Check the address and your connection.');
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new RelayError('NOT_RELAY', 'That address did not answer like a Relay server.');
    }
    const obj = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
    if (res.status === 401) throw new RelayError(path === '/api/login' ? 'WRONG_PASSWORD' : 'SIGNED_OUT', path === '/api/login' ? 'That password is not right.' : 'Relay asked you to sign in again.');
    if (!res.ok || obj.ok !== true) {
      if (typeof obj.ok !== 'boolean') throw new RelayError('NOT_RELAY', 'That address did not answer like a Relay server.');
      throw new RelayError('SERVER', `Relay said: ${String(obj.error ?? 'something went wrong').slice(0, 200)}`);
    }
    return obj;
  }

  /** Signs in and stores the token. Chrome access to the server must already be granted. */
  async connect(serverInput: string, password: string): Promise<RelayConnection> {
    const serverUrl = normalizeServerUrl(serverInput);
    if (!password) throw new RelayError('WRONG_PASSWORD', 'Enter the Relay password.');
    const out = await this.call(serverUrl, '/api/login', { method: 'POST', body: JSON.stringify({ password }) });
    const token = typeof out.token === 'string' ? out.token : '';
    if (!/^v1\.\d+\.[\w-]+$/.test(token)) throw new RelayError('NOT_RELAY', 'That address did not answer like a Relay server.');
    const prev = await this.read();
    // Same server: keep the cursor so nothing is fetched twice. Another server: start over.
    const same = prev?.serverUrl === serverUrl;
    const c: RelayConnection = {
      serverUrl,
      token,
      cursor: same ? prev!.cursor : 0,
      connectedAt: nowIso(),
      lastSyncAt: same ? prev!.lastSyncAt : '',
      status: 'connected',
      accounts: same ? prev!.accounts : [],
    };
    if (prev && !same) await this.mail().removeUnlinked('relay');
    await this.save(c);
    await logActivity(this.db(), 'relay', 'connect', serverUrl);
    return c;
  }

  /**
   * Forgets the token and cursor and deletes downloaded Relay emails that
   * were not linked to a client. Linked emails stay on their clients.
   * Returns the server address so the caller can give back Chrome access.
   */
  async disconnect(): Promise<{ serverUrl: string; removed: number } | null> {
    const c = await this.read();
    await this.db().settings.delete(KEY);
    const removed = await this.mail().removeUnlinked('relay');
    await logActivity(this.db(), 'relay', 'disconnect', c?.serverUrl ?? '');
    return c ? { serverUrl: c.serverUrl, removed } : null;
  }

  private async live(): Promise<RelayConnection> {
    const c = await this.read();
    if (!c) throw new RelayError('NOT_CONNECTED', 'Relay is not connected.');
    if (c.status === 'signed-out') throw new RelayError('SIGNED_OUT', 'Relay asked you to sign in again.');
    return c;
  }

  private async onError(c: RelayConnection, e: unknown): Promise<never> {
    if (e instanceof RelayError && e.code === 'SIGNED_OUT') await this.save({ ...c, status: 'signed-out', token: '' });
    throw e;
  }

  /** Pulls everything that changed since the cursor, page by page. */
  async sync(): Promise<{ added: number; updated: number; pages: number; more: boolean }> {
    let c = await this.live();
    let added = 0;
    let updated = 0;
    let pages = 0;
    let more = true;
    try {
      while (more && pages < MAX_PAGES) {
        const raw = await this.call(c.serverUrl, `/api/sync?cursor=${c.cursor}&limit=${PAGE}`, { token: c.token });
        const page = SyncSchema.safeParse(raw);
        if (!page.success) throw new RelayError('NOT_RELAY', 'Relay sent data ARGES did not expect.');
        for (const it of page.data.items) {
          const p = ItemSchema.safeParse(it);
          if (!p.success || !p.data.msg_id || !p.data.account) continue;
          const m = p.data;
          try {
            const r = await this.mail().upsert(
              {
                accountEmail: m.account,
                messageId: m.msg_id,
                threadId: m.thread_id,
                relayId: m.id,
                fromName: m.from_name,
                fromEmail: m.from_email,
                subject: m.subject,
                snippet: m.snippet.slice(0, 500),
                date: Number.isFinite(m.ts) && m.ts > 0 ? new Date(m.ts).toISOString() : '',
                read: m.read,
                handled: m.handled,
                priority: m.priority,
                spam: m.spam,
              },
              'relay',
            );
            if (r.status === 'added') added++;
            else updated++;
          } catch {
            // A malformed row is skipped; the rest of the page still counts.
          }
        }
        pages++;
        more = page.data.more && page.data.cursor > c.cursor;
        c = {
          ...c,
          cursor: page.data.cursor,
          lastSyncAt: nowIso(),
          accounts: page.data.accounts.map((a) => ({ email: a.email.toLowerCase(), name: a.name || a.auto_name || '', enabled: a.enabled !== false })),
        };
        await this.save(c);
      }
    } catch (e) {
      await this.onError(c, e);
    }
    await this.mail().applyRetention();
    return { added, updated, pages, more };
  }

  /** Fetches one message's text from Relay. Nothing is stored. */
  async fetchText(relayId: string): Promise<string> {
    const c = await this.live();
    try {
      const out = await this.call(c.serverUrl, `/api/mail?id=${encodeURIComponent(relayId)}`, { token: c.token });
      return typeof out.body === 'string' ? out.body.slice(0, 100_000) : '';
    } catch (e) {
      return this.onError(c, e);
    }
  }

  /** Ticks "handled" on the Relay server (an explicit click), then locally. */
  async markHandled(itemId: string, handled: boolean): Promise<void> {
    const c = await this.live();
    const item = await this.mail().get(itemId);
    if (!item.relayId) throw new RelayError('NOT_CONNECTED', 'This email did not come from Relay.');
    try {
      await this.call(c.serverUrl, '/api/mail', { method: 'POST', token: c.token, body: JSON.stringify({ id: item.relayId, handled }) });
    } catch (e) {
      await this.onError(c, e);
    }
    await this.mail().setFlags(itemId, { handled });
  }
}

let shared: RelayConnector | undefined;
export function getRelay(): RelayConnector {
  shared ??= new RelayConnector();
  return shared;
}

export interface InboxSummary {
  state: 'disconnected' | 'signed-out' | 'connected';
  /** Only meaningful when connected and synced at least once; otherwise null (never a false zero). */
  unread: number | null;
  lastSyncAt: string;
}

/** For the overview card: Relay unread only when connected and synced. */
export async function inboxSummary(relay = getRelay(), mail = getMailItems()): Promise<InboxSummary> {
  const c = await relay.read();
  if (!c) return { state: 'disconnected', unread: null, lastSyncAt: '' };
  if (c.status === 'signed-out') return { state: 'signed-out', unread: null, lastSyncAt: c.lastSyncAt };
  if (!c.lastSyncAt) return { state: 'connected', unread: null, lastSyncAt: '' };
  const items = await mail.list();
  return { state: 'connected', unread: items.filter((i) => i.source === 'relay' && !i.read && !i.handled).length, lastSyncAt: c.lastSyncAt };
}
