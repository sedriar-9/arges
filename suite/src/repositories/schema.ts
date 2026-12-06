/**
 * IndexedDB schema and versioned migrations (Dexie).
 *
 * Rules for changing the schema:
 *  1. Never edit a released entry. Append a new entry with the next version.
 *  2. Only list stores whose indexes change; Dexie carries the rest forward.
 *  3. Put data changes in `upgrade`. It runs inside the version-change
 *     transaction, so a throw rolls the whole upgrade back.
 *  4. Add a test in tests/integration/migrations.test.ts that opens a database
 *     at the previous version, writes rows, and upgrades it.
 *
 * Plaintext indexes are deliberately minimal; everything sensitive lives in
 * each row's `sealed` box. The visible fields are listed in
 * docs/privacy/visible-indexes.md and must be kept in sync with this file.
 */
import type { Transaction } from 'dexie';

export interface Migration {
  version: number;
  description: string;
  stores: Record<string, string | null>;
  upgrade?: (tx: Transaction) => Promise<void> | void;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: 'Initial data model from the specification (section 5).',
    stores: {
      clients: 'id, externalId, status, updatedAt',
      cases: 'id, clientId, status, deadline, portalOrigin',
      documents: 'id, clientId, caseId, category, sha256, createdAt',
      extractedFields: 'id, clientId, documentId, fieldKey, reviewState',
      imports: 'id, state, createdAt',
      fieldTemplates: 'id, origin, [origin+pathPattern]',
      checks: 'id, clientId, caseId, createdAt',
      workspaces: 'id, clientId, caseId, updatedAt',
      watchRules: 'id, clientId, caseId, origin',
      watchEvents: 'id, ruleId, observedAt',
      replyTemplates: 'id, category',
      sops: 'id, updatedAt',
      mailLinks: 'id, clientId, caseId, &[accountRef+messageRef]',
      tasks: 'id, clientId, caseId, dueAt',
      activity: 'id, module, timestamp',
      settings: 'key',
    },
  },
  {
    version: 2,
    description:
      'Persisted background jobs (OCR/PDF/import progress survives a closed page); task status index with backfill.',
    stores: {
      jobs: 'id, kind, state, updatedAt',
      tasks: 'id, clientId, caseId, dueAt, status, [clientId+status]',
    },
    async upgrade(tx) {
      await tx
        .table('tasks')
        .toCollection()
        .modify((task: { status?: string }) => {
          if (!task.status) task.status = 'open';
        });
    },
  },
  {
    version: 3,
    description: 'DocReady: encrypted document contents in their own store, so listing documents never loads file bytes.',
    stores: {
      documentBlobs: 'id, clientId',
    },
  },
  {
    version: 4,
    description: 'ProcessBook: redacted step screenshots, encrypted, in their own store.',
    stores: {
      sopImages: 'id, sopId',
    },
  },
];

export const CURRENT_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

/** Every store that exists at the current version, in a stable order. */
export const ALL_STORES = Array.from(
  new Set(MIGRATIONS.flatMap((m) => Object.entries(m.stores).filter(([, v]) => v !== null).map(([k]) => k))),
);
