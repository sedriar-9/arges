import Dexie, { type Table } from 'dexie';
import type { SealedBox } from '../security/crypto';
import { MIGRATIONS, type Migration } from './schema';

export const DEFAULT_DB_NAME = 'arges-agency-suite';

/** Every row may carry one encrypted box with its sensitive fields. */
export interface BaseRow {
  id: string;
  sealed?: SealedBox;
}

export type ClientStatus = 'active' | 'paused' | 'archived';
export interface ClientRow extends BaseRow {
  externalId: string;
  status: ClientStatus;
  createdAt: string;
  updatedAt: string;
  /** 'demo' rows are synthetic fixtures and can be removed in one step. */
  source?: 'demo' | 'user';
}

export type CaseStatus = 'draft' | 'in_progress' | 'submitted' | 'awaiting' | 'decided' | 'closed';
export interface CaseRow extends BaseRow {
  clientId: string;
  status: CaseStatus;
  /** ISO date (YYYY-MM-DD) or empty string. */
  deadline: string;
  /** Origin only (scheme + host), used to offer the case on that site. */
  portalOrigin: string;
  createdAt: string;
  updatedAt: string;
  source?: 'demo' | 'user';
}

export type TaskStatus = 'open' | 'done';
export interface TaskRow extends BaseRow {
  clientId: string;
  caseId: string;
  /** ISO timestamp or empty string. */
  dueAt: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  source?: 'demo' | 'user';
}

export interface ActivityRow {
  id: string;
  module: string;
  action: string;
  entityId: string;
  outcome: 'ok' | 'error' | 'cancelled';
  timestamp: string;
}

export interface SettingRow {
  key: string;
  value: unknown;
}

export interface JobRow {
  id: string;
  kind: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: number;
  updatedAt: string;
}

export type DocumentCategory = 'passport' | 'transcript' | 'certificate' | 'offer' | 'photo' | 'other' | 'unsorted';
export interface DocumentRow extends BaseRow {
  clientId: string;
  caseId: string;
  category: DocumentCategory;
  createdAt: string;
  source?: 'demo' | 'user';
}
/** Encrypted file contents, keyed by the document id. */
export interface DocumentBlobRow {
  id: string;
  clientId: string;
  sealedBlob: SealedBox;
}

/** A redacted ProcessBook screenshot (PNG), encrypted. Originals are never stored. */
export interface SopImageRow {
  id: string;
  sopId: string;
  sealedBlob: SealedBox;
}

/** Rows for stores whose modules arrive in later phases. */
export type GenericRow = BaseRow & Record<string, unknown>;

export class ArgesDb extends Dexie {
  clients!: Table<ClientRow, string>;
  cases!: Table<CaseRow, string>;
  tasks!: Table<TaskRow, string>;
  activity!: Table<ActivityRow, string>;
  settings!: Table<SettingRow, string>;
  jobs!: Table<JobRow, string>;
  documents!: Table<DocumentRow, string>;
  extractedFields!: Table<GenericRow, string>;
  imports!: Table<GenericRow, string>;
  fieldTemplates!: Table<GenericRow, string>;
  checks!: Table<GenericRow, string>;
  workspaces!: Table<GenericRow, string>;
  watchRules!: Table<GenericRow, string>;
  watchEvents!: Table<GenericRow, string>;
  replyTemplates!: Table<GenericRow, string>;
  sops!: Table<GenericRow, string>;
  mailLinks!: Table<GenericRow, string>;
  documentBlobs!: Table<DocumentBlobRow, string>;
  sopImages!: Table<SopImageRow, string>;

  constructor(name = DEFAULT_DB_NAME, migrations: Migration[] = MIGRATIONS) {
    super(name);
    for (const m of migrations) {
      const v = this.version(m.version).stores(m.stores);
      if (m.upgrade) v.upgrade(m.upgrade);
    }
    // Dexie 4 will open a database whose version is higher than ours. Refuse:
    // this build does not know that schema and could write rows it would break.
    const known = Math.max(...migrations.map((m) => m.version));
    // Dexie stores version N as IndexedDB version N * 10.
    this.on('ready', (db) => {
      if (db.backendDB().version > known * 10) {
        db.close();
        throw new DatabaseTooNewError();
      }
    });
  }
}

export class DatabaseTooNewError extends Error {
  code = 'DB_TOO_NEW' as const;
  constructor() {
    super('This data was saved by a newer version of ARGES. Update the extension to open it.');
    this.name = 'DatabaseTooNewError';
  }
}

let shared: ArgesDb | undefined;

/** The database shared by every page in this extension context. */
export function getDb(): ArgesDb {
  shared ??= new ArgesDb();
  return shared;
}

/** Test hook: swap the shared database. */
export function setDb(db: ArgesDb | undefined): void {
  shared = db;
}
