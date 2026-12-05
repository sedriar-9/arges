/**
 * Repositories: the only code that reads or writes client records. They seal
 * and unseal sensitive data and enforce referential integrity (§5).
 */
import { nowIso, uuid } from '../lib/encoding';
import { CaseDataSchema, ClientDataSchema, TaskDataSchema, type CaseData, type ClientData, type TaskData } from '../schemas/records';
import { getVault, type Vault } from '../security/vault';
import { getDb, type ArgesDb, type CaseRow, type CaseStatus, type ClientRow, type ClientStatus, type TaskRow, type TaskStatus } from './db';
import { seal, unseal } from './sealed';
import { logActivity } from './activity';

export interface Client extends Omit<ClientRow, 'sealed'> {
  data: ClientData;
}
export interface Case extends Omit<CaseRow, 'sealed'> {
  data: CaseData;
}
export interface Task extends Omit<TaskRow, 'sealed'> {
  data: TaskData;
}

/** Stores that reference a client by `clientId` and are removed with it. */
export const CLIENT_OWNED_STORES = [
  'cases',
  'tasks',
  'documents',
  'documentBlobs',
  'extractedFields',
  'checks',
  'workspaces',
  'watchRules',
  'mailLinks',
] as const;

export class RepositoryError extends Error {
  constructor(
    public code: 'NOT_FOUND' | 'INVALID' | 'INTEGRITY',
    message: string,
  ) {
    super(message);
    this.name = 'RepositoryError';
  }
}

function strip<T extends { sealed?: unknown }>(row: T): Omit<T, 'sealed'> {
  const { sealed: _sealed, ...rest } = row;
  return rest;
}

export class Repositories {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
  ) {}

  private key() {
    return this.vault().getKey();
  }

  // ---------- clients ----------

  async createClient(input: {
    externalId: string;
    data: ClientData;
    status?: ClientStatus;
    source?: 'demo' | 'user';
  }): Promise<Client> {
    const data = ClientDataSchema.parse(input.data);
    const externalId = input.externalId.trim();
    if (!externalId) throw new RepositoryError('INVALID', 'A client ID is required.');
    const existing = await this.db().clients.where('externalId').equals(externalId).count();
    if (existing) throw new RepositoryError('INTEGRITY', `Client ID ${externalId} is already used.`);
    const at = nowIso();
    const row: ClientRow = {
      id: uuid(),
      externalId,
      status: input.status ?? 'active',
      createdAt: at,
      updatedAt: at,
      source: input.source ?? 'user',
    };
    row.sealed = await seal(await this.key(), 'clients', row.id, data);
    await this.db().clients.add(row);
    await logActivity(this.db(), 'clients', 'create', row.id);
    return { ...strip(row), data };
  }

  async updateClient(id: string, patch: { data?: Partial<ClientData>; status?: ClientStatus }): Promise<Client> {
    const row = await this.db().clients.get(id);
    if (!row?.sealed) throw new RepositoryError('NOT_FOUND', 'Client not found.');
    const key = await this.key();
    const current = await unseal<ClientData>(key, 'clients', id, row.sealed);
    const data = ClientDataSchema.parse({ ...current, ...patch.data });
    const next: ClientRow = { ...row, status: patch.status ?? row.status, updatedAt: nowIso() };
    next.sealed = await seal(key, 'clients', id, data);
    await this.db().clients.put(next);
    await logActivity(this.db(), 'clients', 'update', id);
    return { ...strip(next), data };
  }

  async getClient(id: string): Promise<Client> {
    const row = await this.db().clients.get(id);
    if (!row?.sealed) throw new RepositoryError('NOT_FOUND', 'Client not found.');
    return { ...strip(row), data: await unseal<ClientData>(await this.key(), 'clients', id, row.sealed) };
  }

  async listClients(): Promise<Client[]> {
    const key = await this.key();
    const rows = await this.db().clients.toArray();
    return Promise.all(rows.map(async (r) => ({ ...strip(r), data: await unseal<ClientData>(key, 'clients', r.id, r.sealed!) })));
  }

  /** Counts what deleting a client would remove, for the confirmation dialog. */
  async previewClientDeletion(clientId: string): Promise<Record<string, number>> {
    const db = this.db();
    const counts: Record<string, number> = {};
    for (const store of CLIENT_OWNED_STORES) {
      counts[store] = await db.table(store).where('clientId').equals(clientId).count();
    }
    return counts;
  }

  /** Deletes a client and everything it owns in one transaction. */
  async deleteClient(clientId: string): Promise<void> {
    const db = this.db();
    const tables = [db.clients, ...CLIENT_OWNED_STORES.map((s) => db.table(s)), db.watchEvents];
    await db.transaction('rw', tables, async () => {
      const ruleIds = (await db.watchRules.where('clientId').equals(clientId).primaryKeys()) as string[];
      if (ruleIds.length) await db.watchEvents.where('ruleId').anyOf(ruleIds).delete();
      for (const store of CLIENT_OWNED_STORES) await db.table(store).where('clientId').equals(clientId).delete();
      await db.clients.delete(clientId);
    });
    await logActivity(db, 'clients', 'delete', clientId);
  }

  // ---------- cases ----------

  async createCase(input: {
    clientId: string;
    data: CaseData;
    status?: CaseStatus;
    deadline?: string;
    source?: 'demo' | 'user';
  }): Promise<Case> {
    if (!(await this.db().clients.get(input.clientId))) throw new RepositoryError('INTEGRITY', 'The client does not exist.');
    const data = CaseDataSchema.parse(input.data);
    const at = nowIso();
    const row: CaseRow = {
      id: uuid(),
      clientId: input.clientId,
      status: input.status ?? 'draft',
      deadline: input.deadline ?? '',
      portalOrigin: originOf(data.portalUrl),
      createdAt: at,
      updatedAt: at,
      source: input.source ?? 'user',
    };
    row.sealed = await seal(await this.key(), 'cases', row.id, data);
    await this.db().cases.add(row);
    await logActivity(this.db(), 'cases', 'create', row.id);
    return { ...strip(row), data };
  }

  async listCases(clientId?: string): Promise<Case[]> {
    const key = await this.key();
    const table = this.db().cases;
    const rows = clientId ? await table.where('clientId').equals(clientId).toArray() : await table.toArray();
    return Promise.all(rows.map(async (r) => ({ ...strip(r), data: await unseal<CaseData>(key, 'cases', r.id, r.sealed!) })));
  }

  async getCase(id: string): Promise<Case> {
    const row = await this.db().cases.get(id);
    if (!row?.sealed) throw new RepositoryError('NOT_FOUND', 'Case not found.');
    return { ...strip(row), data: await unseal<CaseData>(await this.key(), 'cases', id, row.sealed) };
  }

  async updateCase(id: string, patch: { data?: Partial<CaseData>; status?: CaseStatus; deadline?: string }): Promise<Case> {
    const row = await this.db().cases.get(id);
    if (!row?.sealed) throw new RepositoryError('NOT_FOUND', 'Case not found.');
    const key = await this.key();
    const current = await unseal<CaseData>(key, 'cases', id, row.sealed);
    const data = CaseDataSchema.parse({ ...current, ...patch.data });
    if (patch.deadline !== undefined && patch.deadline !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(patch.deadline)) {
      throw new RepositoryError('INVALID', 'Deadline must be a date.');
    }
    const next: CaseRow = {
      ...row,
      status: patch.status ?? row.status,
      deadline: patch.deadline ?? row.deadline,
      portalOrigin: originOf(data.portalUrl),
      updatedAt: nowIso(),
    };
    next.sealed = await seal(key, 'cases', id, data);
    await this.db().cases.put(next);
    await logActivity(this.db(), 'cases', 'update', id);
    return { ...strip(next), data };
  }

  /** Deletes a case; its tasks stay with the client but lose the case link. */
  async deleteCase(id: string): Promise<void> {
    const db = this.db();
    await db.transaction('rw', [db.cases, db.tasks], async () => {
      await db.tasks.where('caseId').equals(id).modify({ caseId: '' });
      await db.cases.delete(id);
    });
    await logActivity(db, 'cases', 'delete', id);
  }

  // ---------- tasks ----------

  async createTask(input: {
    clientId?: string;
    caseId?: string;
    data: TaskData;
    dueAt?: string;
    source?: 'demo' | 'user';
  }): Promise<Task> {
    const db = this.db();
    if (input.clientId && !(await db.clients.get(input.clientId))) throw new RepositoryError('INTEGRITY', 'The client does not exist.');
    if (input.caseId) {
      const c = await db.cases.get(input.caseId);
      if (!c || (input.clientId && c.clientId !== input.clientId)) throw new RepositoryError('INTEGRITY', 'The case does not belong to that client.');
    }
    const data = TaskDataSchema.parse(input.data);
    const at = nowIso();
    const row: TaskRow = {
      id: uuid(),
      clientId: input.clientId ?? '',
      caseId: input.caseId ?? '',
      dueAt: input.dueAt ?? '',
      status: 'open',
      createdAt: at,
      updatedAt: at,
      source: input.source ?? 'user',
    };
    row.sealed = await seal(await this.key(), 'tasks', row.id, data);
    await db.tasks.add(row);
    await logActivity(db, 'tasks', 'create', row.id);
    return { ...strip(row), data };
  }

  async listTasks(clientId?: string): Promise<Task[]> {
    const key = await this.key();
    const table = this.db().tasks;
    const rows = clientId ? await table.where('clientId').equals(clientId).toArray() : await table.toArray();
    return Promise.all(rows.map(async (r) => ({ ...strip(r), data: await unseal<TaskData>(key, 'tasks', r.id, r.sealed!) })));
  }

  async updateTask(id: string, patch: { data?: Partial<TaskData>; status?: TaskStatus; dueAt?: string }): Promise<Task> {
    const row = await this.db().tasks.get(id);
    if (!row?.sealed) throw new RepositoryError('NOT_FOUND', 'Task not found.');
    const key = await this.key();
    const current = await unseal<TaskData>(key, 'tasks', id, row.sealed);
    const data = TaskDataSchema.parse({ ...current, ...patch.data });
    const next: TaskRow = { ...row, status: patch.status ?? row.status, dueAt: patch.dueAt ?? row.dueAt, updatedAt: nowIso() };
    next.sealed = await seal(key, 'tasks', id, data);
    await this.db().tasks.put(next);
    await logActivity(this.db(), 'tasks', patch.status === 'done' ? 'complete' : 'update', id);
    return { ...strip(next), data };
  }

  async deleteTask(id: string): Promise<void> {
    await this.db().tasks.delete(id);
    await logActivity(this.db(), 'tasks', 'delete', id);
  }

  // ---------- counts for the overview (no decryption needed) ----------

  async overviewCounts(today = new Date()): Promise<{ activeClients: number; openCases: number; tasksDue: number }> {
    const db = this.db();
    const end = new Date(today);
    end.setHours(23, 59, 59, 999);
    const [activeClients, openCases, tasksDue] = await Promise.all([
      db.clients.where('status').equals('active').count(),
      db.cases.where('status').noneOf(['decided', 'closed']).count(),
      db.tasks
        .where('status')
        .equals('open')
        .filter((t) => t.dueAt !== '' && t.dueAt <= end.toISOString())
        .count(),
    ]);
    return { activeClients, openCases, tasksDue };
  }
}

export function originOf(url: string | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch {
    return '';
  }
}

let sharedRepos: Repositories | undefined;
export function getRepos(): Repositories {
  sharedRepos ??= new Repositories();
  return sharedRepos;
}
