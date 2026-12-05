/**
 * Writes an import plan in one IndexedDB transaction. If anything fails (for
 * example a client ID was taken, or a client changed, since the preview),
 * nothing is written.
 */
import { nowIso, uuid } from '../../lib/encoding';
import { getDb, type ArgesDb, type ClientRow } from '../../repositories/db';
import { seal, unseal } from '../../repositories/sealed';
import { logActivity } from '../../repositories/activity';
import type { ClientData } from '../../schemas/records';
import { getVault, type Vault } from '../../security/vault';
import { mergeData, type ImportPlan } from './plan';

export class ImportCommitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportCommitError';
  }
}

export interface ImportResult {
  importId: string;
  created: number;
  merged: number;
  skipped: number;
}

export async function commitImport(
  plan: ImportPlan,
  sourceName: string,
  opts: { db?: ArgesDb; vault?: Vault } = {},
): Promise<ImportResult> {
  const db = opts.db ?? getDb();
  const key = await (opts.vault ?? getVault()).getKey();
  const at = nowIso();
  const creates: ClientRow[] = [];
  const merges: { row: ClientRow; expectUpdatedAt: string }[] = [];

  // Encrypt first: an IndexedDB transaction closes if it awaits Web Crypto.
  for (const r of plan.rows) {
    if (r.action === 'new') {
      if (!r.allowed.includes('new')) throw new ImportCommitError(`Row ${r.rowNumber} cannot be created.`);
      const row: ClientRow = { id: uuid(), externalId: r.externalId, status: 'active', createdAt: at, updatedAt: at, source: 'user' };
      row.sealed = await seal(key, 'clients', row.id, r.data);
      creates.push(row);
    } else if (r.action === 'merge') {
      if (!r.duplicate || !r.allowed.includes('merge')) throw new ImportCommitError(`Row ${r.rowNumber} has nothing to merge into.`);
      const existing = await db.clients.get(r.duplicate.clientId);
      if (!existing?.sealed) throw new ImportCommitError(`The client for row ${r.rowNumber} no longer exists. Check the file again.`);
      const current = await unseal<ClientData>(key, 'clients', existing.id, existing.sealed);
      const row: ClientRow = { ...existing, updatedAt: at };
      row.sealed = await seal(key, 'clients', existing.id, mergeData(current, r.data));
      merges.push({ row, expectUpdatedAt: r.duplicate.updatedAt });
    }
  }

  const importId = uuid();
  const skipped = plan.rows.filter((r) => r.action === 'skip').length;
  const counts = { rows: plan.rows.length, created: creates.length, merged: merges.length, skipped };
  const importRow = { id: importId, state: 'committed', createdAt: at, counts, mappingId: '', sealed: await seal(key, 'imports', importId, { sourceName, createdIds: creates.map((c) => c.id) }) };

  await db.transaction('rw', [db.clients, db.imports, db.activity], async () => {
    for (const c of creates) {
      if (await db.clients.where('externalId').equals(c.externalId).count()) {
        throw new ImportCommitError(`Client ID ${c.externalId} is already in use. Nothing was imported.`);
      }
    }
    for (const m of merges) {
      const now = await db.clients.get(m.row.id);
      if (!now || now.updatedAt !== m.expectUpdatedAt) {
        throw new ImportCommitError(`Client ${m.row.externalId} changed after the preview. Nothing was imported; check the file again.`);
      }
    }
    await db.clients.bulkAdd(creates);
    await db.clients.bulkPut(merges.map((m) => m.row));
    await db.imports.add(importRow);
    await logActivity(db, 'sheetflow', 'import', importId);
  });
  return { importId, created: creates.length, merged: merges.length, skipped };
}

export interface ImportSummary {
  id: string;
  createdAt: string;
  sourceName: string;
  counts: { rows: number; created: number; merged: number; skipped: number };
}

export async function listImports(opts: { db?: ArgesDb; vault?: Vault } = {}): Promise<ImportSummary[]> {
  const db = opts.db ?? getDb();
  const key = await (opts.vault ?? getVault()).getKey();
  const rows = await db.imports.orderBy('createdAt').reverse().toArray();
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      createdAt: String(r.createdAt),
      counts: r.counts as ImportSummary['counts'],
      sourceName: r.sealed ? (await unseal<{ sourceName: string }>(key, 'imports', r.id, r.sealed)).sourceName : '',
    })),
  );
}
