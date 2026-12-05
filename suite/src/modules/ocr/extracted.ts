/**
 * Extracted document values (spec §5 extractedFields) and saving reviewed
 * values into the client profile. Values are sealed; visible: id, clientId,
 * documentId, fieldKey, reviewState.
 */
import { nowIso, uuid } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb } from '../../repositories/db';
import { getRepos, type Client, type Repositories } from '../../repositories/repos';
import { seal, unseal } from '../../repositories/sealed';
import type { ClientData } from '../../schemas/records';
import { getVault, type Vault } from '../../security/vault';
import type { ExtractStatus, ExtractedValue } from './passport';

export type ReviewState = 'needs_review' | 'verified' | 'accepted';

interface Row {
  id: string;
  clientId: string;
  documentId: string;
  fieldKey: string;
  reviewState: ReviewState;
  sealed: import('../../security/crypto').SealedBox;
}

interface Body {
  label: string;
  value: string;
  raw: string;
  status: ExtractStatus;
  reason?: string;
  kind: 'text' | 'date';
  documentName: string;
  at: string;
}

export interface DocumentValue extends Body {
  id: string;
  documentId: string;
  fieldKey: string;
  reviewState: ReviewState;
}

/** Merges chosen values into profile data. Raw readings go to `originals`; nothing else changes. */
export function mergeIntoProfile(data: ClientData, chosen: ExtractedValue[]): ClientData {
  const next: ClientData = { ...data, custom: [...(data.custom ?? [])], originals: { ...(data.originals ?? {}) } };
  for (const v of chosen) {
    if (!v.value) continue;
    if (v.target.startsWith('custom:')) {
      const def = v.custom ?? { key: v.target.slice(7), label: v.label, type: v.kind };
      const i = next.custom!.findIndex((c) => c.key === def.key);
      const field = { key: def.key, label: def.label, type: def.type, value: v.value };
      if (i >= 0) next.custom![i] = { ...next.custom![i]!, value: v.value };
      else next.custom!.push(field);
    } else {
      (next as Record<string, unknown>)[v.target] = v.value;
    }
    if (v.raw && v.raw !== v.value) next.originals![v.target] = v.raw;
  }
  if (!next.custom!.length) delete next.custom;
  return next;
}

export class Extracted {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
    private readonly repos: () => Repositories = getRepos,
  ) {}

  private table() {
    return this.db().extractedFields as unknown as import('dexie').Table<Row, string>;
  }

  /** Records what a document says (one row per field), replacing earlier rows for that document. */
  async record(clientId: string, documentId: string, documentName: string, values: ExtractedValue[]): Promise<void> {
    const key = await this.vault().getKey();
    const at = nowIso();
    const rows: Row[] = [];
    for (const v of values) {
      if (!v.value) continue;
      const id = uuid();
      const body: Body = { label: v.label, value: v.value, raw: v.raw, status: v.status, reason: v.reason, kind: v.kind, documentName, at };
      rows.push({ id, clientId, documentId, fieldKey: v.target, reviewState: v.status === 'review' ? 'needs_review' : 'verified', sealed: await seal(key, 'extractedFields', id, body) });
    }
    const t = this.table();
    await this.db().transaction('rw', t, async () => {
      await t.where('documentId').equals(documentId).delete();
      await t.bulkAdd(rows);
    });
  }

  async list(clientId: string): Promise<DocumentValue[]> {
    const key = await this.vault().getKey();
    const rows = await this.table().where('clientId').equals(clientId).toArray();
    const all = await Promise.all(
      rows.map(async (r) => ({ id: r.id, documentId: r.documentId, fieldKey: r.fieldKey, reviewState: r.reviewState, ...(await unseal<Body>(key, 'extractedFields', r.id, r.sealed)) })),
    );
    return all.sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Latest value per field across the client's documents. */
  async latestByField(clientId: string): Promise<Map<string, DocumentValue>> {
    const out = new Map<string, DocumentValue>();
    for (const v of await this.list(clientId)) if (!out.has(v.fieldKey)) out.set(v.fieldKey, v);
    return out;
  }

  /** Saves reviewed values to the profile and marks the document values as accepted. */
  async applyToProfile(client: Client, chosen: ExtractedValue[], documentId?: string): Promise<Client> {
    const data = mergeIntoProfile(client.data, chosen);
    const updated = await this.repos().updateClient(client.id, { data });
    if (documentId) {
      const t = this.table();
      const keys = new Set(chosen.map((c) => c.target));
      await t
        .where('documentId')
        .equals(documentId)
        .modify((r) => {
          if (keys.has(r.fieldKey)) r.reviewState = 'accepted';
        });
    }
    await logActivity(this.db(), 'smartcopy', 'ocr.apply', client.id);
    return updated;
  }
}

let shared: Extracted | undefined;
export function getExtracted(): Extracted {
  shared ??= new Extracted();
  return shared;
}
