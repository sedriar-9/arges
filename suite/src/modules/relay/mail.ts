/**
 * Local email items (spec §4.1, §5 `mailLinks`). One row per message that the
 * employee imported from Gmail, added by hand, or that came from a connected
 * Relay server.
 *
 * Visible: id, clientId, caseId, accountRef, messageRef, source, importedAt,
 * linkState. `accountRef` is a random id from a sealed account directory, so
 * mailbox addresses are not readable in the database; `messageRef` is a hash
 * of provider + message id. The unique index [accountRef+messageRef] means
 * the same message in the same mailbox is stored once, however often it is
 * imported and by which path. Everything else (addresses, subject, text) is
 * sealed. Message text is kept only when the employee asks for it.
 */
import { nowIso, randomBytes, sha256Hex, utf8, uuid } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb, type GenericRow } from '../../repositories/db';
import { seal, unseal } from '../../repositories/sealed';
import { getVault, type Vault } from '../../security/vault';
import { normEmail } from './match';

export type MailSource = 'gmail' | 'relay' | 'manual';
export type LinkState = 'unlinked' | 'linked';

export interface MailBody {
  provider: 'gmail';
  accountEmail: string;
  messageId: string;
  threadId: string;
  /** The message's id on the Relay server; empty for standalone items. */
  relayId: string;
  fromName: string;
  fromEmail: string;
  toEmails: string[];
  subject: string;
  snippet: string;
  /** ISO timestamp of the message, or empty when unknown. */
  date: string;
  /** Saved message text. Empty unless the employee chose to keep it. */
  text: string;
  textSavedAt: string;
  /** Read and handled ticks from Relay. Standalone items start unread. */
  read: boolean;
  handled: boolean;
  priority: string;
  spam: boolean;
  linkedAt: string;
}

export interface MailItem extends MailBody {
  id: string;
  clientId: string;
  caseId: string;
  accountRef: string;
  messageRef: string;
  source: MailSource;
  importedAt: string;
  linkState: LinkState;
}

interface MailRow extends GenericRow {
  clientId: string;
  caseId: string;
  accountRef: string;
  messageRef: string;
  source: MailSource;
  importedAt: string;
  linkState: LinkState;
}

export interface MailInput {
  accountEmail: string;
  messageId: string;
  threadId?: string;
  relayId?: string;
  fromName?: string;
  fromEmail?: string;
  toEmails?: string[];
  subject?: string;
  snippet?: string;
  date?: string;
  /** Kept only when `saveText` is true. */
  text?: string;
  saveText?: boolean;
  read?: boolean;
  handled?: boolean;
  priority?: string;
  spam?: boolean;
}

export interface MailAccount {
  ref: string;
  email: string;
}

const ACCOUNTS_KEY = 'mail.accounts';
const RETENTION_KEY = 'relay.retentionDays';
export const RETENTION_CHOICES = [7, 30, 90, 365] as const;
export const DEFAULT_RETENTION_DAYS = 30;
const MAX_TEXT = 100_000;

export class MailError extends Error {
  constructor(
    public code: 'INVALID' | 'NOT_FOUND' | 'INTEGRITY',
    message: string,
  ) {
    super(message);
    this.name = 'MailError';
  }
}

const clip = (s: string | undefined, n: number) => (s ?? '').slice(0, n);

export async function messageRefOf(messageId: string): Promise<string> {
  return (await sha256Hex(utf8.encode(`gmail:${messageId.trim().toLowerCase()}`))).slice(0, 32);
}

export class MailItems {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
  ) {}

  private key() {
    return this.vault().getKey();
  }

  // ---------- account directory (sealed) ----------

  async listAccounts(): Promise<MailAccount[]> {
    const row = await this.db().settings.get(ACCOUNTS_KEY);
    const box = (row?.value as { sealed?: GenericRow['sealed'] } | undefined)?.sealed;
    if (!box) return [];
    return unseal<MailAccount[]>(await this.key(), 'settings', ACCOUNTS_KEY, box);
  }

  private async writeAccounts(list: MailAccount[]) {
    await this.db().settings.put({ key: ACCOUNTS_KEY, value: { sealed: await seal(await this.key(), 'settings', ACCOUNTS_KEY, list) } });
  }

  /** The opaque reference for a mailbox, created on first use. */
  async accountRef(email: string): Promise<string> {
    const e = normEmail(email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new MailError('INVALID', 'The mailbox address is not valid.');
    const list = await this.listAccounts();
    const hit = list.find((a) => a.email === e);
    if (hit) return hit.ref;
    const ref = `acc_${[...randomBytes(8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    await this.writeAccounts([...list, { ref, email: e }]);
    return ref;
  }

  // ---------- items ----------

  private async toItem(r: MailRow): Promise<MailItem> {
    const body = await unseal<MailBody>(await this.key(), 'mailLinks', r.id, r.sealed!);
    const { sealed: _s, ...rest } = r;
    return { ...(rest as Omit<MailRow, 'sealed'>), ...body } as MailItem;
  }

  private async write(row: MailRow, body: MailBody) {
    row.sealed = await seal(await this.key(), 'mailLinks', row.id, body);
    await this.db().mailLinks.put(row);
  }

  async list(): Promise<MailItem[]> {
    const rows = (await this.db().mailLinks.toArray()) as MailRow[];
    const items = await Promise.all(rows.map((r) => this.toItem(r)));
    return items.sort((a, b) => (b.date || b.importedAt).localeCompare(a.date || a.importedAt));
  }

  async listForClient(clientId: string): Promise<MailItem[]> {
    const rows = (await this.db().mailLinks.where('clientId').equals(clientId).toArray()) as MailRow[];
    const items = await Promise.all(rows.map((r) => this.toItem(r)));
    return items.sort((a, b) => (b.date || b.importedAt).localeCompare(a.date || a.importedAt));
  }

  async get(id: string): Promise<MailItem> {
    const r = (await this.db().mailLinks.get(id)) as MailRow | undefined;
    if (!r?.sealed) throw new MailError('NOT_FOUND', 'That email is no longer saved.');
    return this.toItem(r);
  }

  /**
   * Adds a message, or updates the one already saved for the same mailbox and
   * message id. Never creates a duplicate and never changes an existing link.
   */
  async upsert(input: MailInput, source: MailSource): Promise<{ id: string; status: 'added' | 'updated' }> {
    const messageId = input.messageId.trim();
    if (!/^[0-9a-z_-]{4,64}$/i.test(messageId)) throw new MailError('INVALID', 'The message id is not valid.');
    const accountRef = await this.accountRef(input.accountEmail);
    const messageRef = await messageRefOf(messageId);
    const db = this.db();
    const existing = (await db.mailLinks.where('[accountRef+messageRef]').equals([accountRef, messageRef]).first()) as MailRow | undefined;
    const text = input.saveText ? clip(input.text, MAX_TEXT) : '';

    if (existing?.sealed) {
      const cur = await this.toItem(existing);
      const pick = <T>(v: T | undefined, old: T): T => (v === undefined || v === '' ? old : v);
      const body: MailBody = {
        provider: 'gmail',
        accountEmail: cur.accountEmail,
        messageId: cur.messageId,
        threadId: pick(clip(input.threadId, 64), cur.threadId),
        relayId: pick(clip(input.relayId, 400), cur.relayId),
        fromName: pick(clip(input.fromName, 300), cur.fromName),
        fromEmail: pick(normEmail(clip(input.fromEmail, 320)), cur.fromEmail),
        toEmails: input.toEmails?.length ? input.toEmails.map((e) => normEmail(e)).slice(0, 100) : cur.toEmails,
        subject: pick(clip(input.subject, 1000), cur.subject),
        snippet: pick(clip(input.snippet, 500), cur.snippet),
        date: pick(input.date, cur.date),
        text: text || cur.text,
        textSavedAt: text ? nowIso() : cur.textSavedAt,
        read: input.read ?? cur.read,
        handled: input.handled ?? cur.handled,
        priority: pick(clip(input.priority, 20), cur.priority),
        spam: input.spam ?? cur.spam,
        linkedAt: cur.linkedAt,
      };
      const { sealed: _s, ...row } = existing;
      // A message seen through Relay and saved from Gmail stays one item; Relay wins as the source so disconnect handles it.
      const merged: MailRow = { ...(row as MailRow), source: existing.source === 'relay' || source === 'relay' ? 'relay' : existing.source };
      await this.write(merged, body);
      return { id: existing.id, status: 'updated' };
    }

    const row: MailRow = {
      id: uuid(),
      clientId: '',
      caseId: '',
      accountRef,
      messageRef,
      source,
      importedAt: nowIso(),
      linkState: 'unlinked',
    };
    const body: MailBody = {
      provider: 'gmail',
      accountEmail: normEmail(input.accountEmail),
      messageId,
      threadId: clip(input.threadId, 64),
      relayId: clip(input.relayId, 400),
      fromName: clip(input.fromName, 300),
      fromEmail: normEmail(clip(input.fromEmail, 320)),
      toEmails: (input.toEmails ?? []).map((e) => normEmail(e)).slice(0, 100),
      subject: clip(input.subject, 1000),
      // A preview line comes from the text only when the text itself may be kept.
      snippet: clip(input.snippet || (input.saveText ? (input.text ?? '').replace(/\s+/g, ' ').trim() : ''), 500),
      date: input.date ?? '',
      text,
      textSavedAt: text ? nowIso() : '',
      read: input.read ?? false,
      handled: input.handled ?? false,
      priority: clip(input.priority, 20),
      spam: input.spam ?? false,
      linkedAt: '',
    };
    await this.write(row, body);
    if (source !== 'relay') await logActivity(this.db(), 'relay', 'import', row.id);
    return { id: row.id, status: 'added' };
  }

  private async update(id: string, f: (row: MailRow, body: MailBody) => void | Promise<void>): Promise<MailItem> {
    const r = (await this.db().mailLinks.get(id)) as MailRow | undefined;
    if (!r?.sealed) throw new MailError('NOT_FOUND', 'That email is no longer saved.');
    const item = await this.toItem(r);
    const { id: _i, clientId, caseId, accountRef, messageRef, source, importedAt, linkState, ...body } = item;
    const row: MailRow = { id, clientId, caseId, accountRef, messageRef, source, importedAt, linkState };
    await f(row, body);
    await this.write(row, body);
    return { ...row, ...body } as MailItem;
  }

  /** Links an email to a client (and optionally a case). Only ever called from an explicit click. */
  async link(id: string, clientId: string, caseId = ''): Promise<MailItem> {
    const db = this.db();
    if (!(await db.clients.get(clientId))) throw new MailError('INTEGRITY', 'That client no longer exists.');
    if (caseId) {
      const c = await db.cases.get(caseId);
      if (!c || c.clientId !== clientId) throw new MailError('INTEGRITY', 'That case does not belong to this client.');
    }
    const out = await this.update(id, (row, body) => {
      row.clientId = clientId;
      row.caseId = caseId;
      row.linkState = 'linked';
      body.linkedAt = nowIso();
    });
    await logActivity(db, 'relay', 'link', id);
    return out;
  }

  async unlink(id: string): Promise<MailItem> {
    const out = await this.update(id, (row, body) => {
      row.clientId = '';
      row.caseId = '';
      row.linkState = 'unlinked';
      body.linkedAt = '';
    });
    await logActivity(this.db(), 'relay', 'unlink', id);
    return out;
  }

  async saveText(id: string, text: string): Promise<MailItem> {
    return this.update(id, (_row, body) => {
      body.text = clip(text, MAX_TEXT);
      body.textSavedAt = body.text ? nowIso() : '';
    });
  }

  async clearText(id: string): Promise<MailItem> {
    return this.update(id, (_row, body) => {
      body.text = '';
      body.textSavedAt = '';
    });
  }

  async setFlags(id: string, flags: { read?: boolean; handled?: boolean }): Promise<MailItem> {
    return this.update(id, (_row, body) => {
      if (flags.read !== undefined) body.read = flags.read;
      if (flags.handled !== undefined) body.handled = flags.handled;
    });
  }

  async remove(id: string): Promise<void> {
    await this.db().mailLinks.delete(id);
    await logActivity(this.db(), 'relay', 'delete', id);
  }

  /** Deletes unlinked items of a source (used on Relay disconnect). Linked emails stay with their clients. */
  async removeUnlinked(source: MailSource): Promise<number> {
    return this.db().mailLinks.filter((r) => (r as MailRow).source === source && (r as MailRow).linkState !== 'linked').delete();
  }

  async retentionDays(): Promise<number> {
    const v = (await this.db().settings.get(RETENTION_KEY))?.value;
    return typeof v === 'number' && (RETENTION_CHOICES as readonly number[]).includes(v) ? v : DEFAULT_RETENTION_DAYS;
  }

  async setRetentionDays(days: number): Promise<void> {
    if (!(RETENTION_CHOICES as readonly number[]).includes(days)) throw new MailError('INVALID', 'Choose one of the listed periods.');
    await this.db().settings.put({ key: RETENTION_KEY, value: days });
  }

  /** Removes emails that were never linked to a client and were saved more than `days` ago. */
  async applyRetention(now = new Date()): Promise<number> {
    const days = await this.retentionDays();
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
    return this.db().mailLinks.filter((r) => (r as MailRow).linkState !== 'linked' && String((r as MailRow).importedAt) < cutoff).delete();
  }
}

let shared: MailItems | undefined;
export function getMailItems(): MailItems {
  shared ??= new MailItems();
  return shared;
}
