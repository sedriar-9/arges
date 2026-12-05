/**
 * Documents repository (spec §4.2, §5). File bytes are encrypted into
 * `documentBlobs` (AAD `arges:documentBlobs:<id>:blob`); name, type, size,
 * pages, hash and provenance are sealed in the document row. Visible: id,
 * clientId, caseId, category, createdAt.
 *
 * Originals are never changed: every operation writes a NEW document that
 * records which documents it was made from.
 */
import { nowIso, sha256Hex, utf8, uuid } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb, type DocumentCategory, type DocumentRow } from '../../repositories/db';
import { seal, unseal } from '../../repositories/sealed';
import { decryptBytes, encryptBytes } from '../../security/crypto';
import { getVault, type Vault } from '../../security/vault';
import { classifyByName } from './classify';
import { FileRejected, inspectFile, looksSigned, type FileKind, LIMITS } from './files';

export interface DocumentMeta {
  name: string;
  kind: FileKind;
  mime: string;
  size: number;
  pages: number;
  width?: number;
  height?: number;
  sha256: string;
  /** Name to use on export; empty = derived from the checklist naming rule. */
  targetName?: string;
  derivedFrom?: string[];
  operation?: string;
  signed?: boolean;
  categoryReason?: string;
}

export interface DocumentItem extends Omit<DocumentRow, 'sealed'> {
  meta: DocumentMeta;
}

const blobAad = (id: string) => utf8.encode(`arges:documentBlobs:${id}:blob`);

export interface AddResult {
  added: DocumentItem[];
  rejected: { name: string; message: string }[];
  duplicates: string[];
}

export class Documents {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
  ) {}

  private key() {
    return this.vault().getKey();
  }

  async list(clientId: string): Promise<DocumentItem[]> {
    const key = await this.key();
    const rows = await this.db().documents.where('clientId').equals(clientId).toArray();
    const items = await Promise.all(
      rows.map(async (r) => {
        const { sealed, ...rest } = r;
        return { ...rest, meta: await unseal<DocumentMeta>(key, 'documents', r.id, sealed!) };
      }),
    );
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.meta.name.localeCompare(b.meta.name));
  }

  async get(id: string): Promise<DocumentItem> {
    const r = await this.db().documents.get(id);
    if (!r?.sealed) throw new Error('Document not found.');
    const { sealed, ...rest } = r;
    return { ...rest, meta: await unseal<DocumentMeta>(await this.key(), 'documents', id, sealed) };
  }

  async bytes(id: string): Promise<Uint8Array<ArrayBuffer>> {
    const row = await this.db().documentBlobs.get(id);
    if (!row) throw new Error('The file contents are missing.');
    return decryptBytes(await this.key(), row.sealedBlob, blobAad(id));
  }

  private async write(
    clientId: string,
    bytes: Uint8Array,
    meta: DocumentMeta,
    category: DocumentCategory,
    caseId = '',
  ): Promise<DocumentItem> {
    const db = this.db();
    if (!(await db.clients.get(clientId))) throw new Error('Client not found.');
    const key = await this.key();
    const id = uuid();
    const row: DocumentRow = { id, clientId, caseId, category, createdAt: nowIso(), source: 'user' };
    row.sealed = await seal(key, 'documents', id, meta);
    const sealedBlob = await encryptBytes(key, new Uint8Array(bytes) as Uint8Array<ArrayBuffer>, blobAad(id));
    await db.transaction('rw', db.documents, db.documentBlobs, async () => {
      await db.documents.add(row);
      await db.documentBlobs.add({ id, clientId, sealedBlob });
    });
    const { sealed: _s, ...rest } = row;
    return { ...rest, meta };
  }

  /** Adds files one by one: a bad file is reported and skipped, the rest still go in. */
  async addFiles(clientId: string, files: { name: string; bytes: Uint8Array }[], opts: { caseId?: string; limits?: typeof LIMITS } = {}): Promise<AddResult> {
    const result: AddResult = { added: [], rejected: [], duplicates: [] };
    const existing = new Set((await this.list(clientId)).map((d) => d.meta.sha256));
    for (const f of files) {
      try {
        const info = await inspectFile(f.bytes, opts.limits);
        const sha256 = await sha256Hex(new Uint8Array(f.bytes) as Uint8Array<ArrayBuffer>);
        if (existing.has(sha256)) {
          result.duplicates.push(f.name);
          continue;
        }
        const guess = classifyByName(f.name);
        const meta: DocumentMeta = {
          name: f.name.slice(0, 255),
          kind: info.kind,
          mime: info.mime,
          size: info.size,
          pages: info.pages,
          ...(info.width ? { width: info.width, height: info.height } : {}),
          sha256,
          signed: info.kind === 'pdf' ? looksSigned(f.bytes) : false,
          categoryReason: guess.reason,
        };
        result.added.push(await this.write(clientId, f.bytes, meta, guess.category, opts.caseId));
        existing.add(sha256);
      } catch (e) {
        result.rejected.push({ name: f.name, message: e instanceof FileRejected ? e.message : 'The file could not be added.' });
      }
    }
    if (result.added.length) await logActivity(this.db(), 'docready', 'add', clientId);
    return result;
  }

  /** Stores the result of an operation as a new document. */
  async addDerived(
    clientId: string,
    from: DocumentItem[],
    bytes: Uint8Array,
    o: { name: string; operation: string; category?: DocumentCategory },
  ): Promise<DocumentItem> {
    if (from.some((d) => d.clientId !== clientId)) throw new Error('All files must belong to the same client.');
    const info = await inspectFile(bytes, { ...LIMITS, maxBytes: Math.max(LIMITS.maxBytes, bytes.length) });
    const meta: DocumentMeta = {
      name: o.name.slice(0, 255),
      kind: info.kind,
      mime: info.mime,
      size: info.size,
      pages: info.pages,
      ...(info.width ? { width: info.width, height: info.height } : {}),
      sha256: await sha256Hex(new Uint8Array(bytes) as Uint8Array<ArrayBuffer>),
      derivedFrom: from.map((d) => d.id),
      operation: o.operation,
    };
    const category = o.category ?? (from.length && from.every((d) => d.category === from[0]!.category) ? from[0]!.category : 'unsorted');
    const item = await this.write(clientId, bytes, meta, category, from[0]?.caseId ?? '');
    await logActivity(this.db(), 'docready', o.operation, item.id);
    return item;
  }

  async update(id: string, patch: { category?: DocumentCategory; targetName?: string; caseId?: string }): Promise<DocumentItem> {
    const db = this.db();
    const row = await db.documents.get(id);
    if (!row?.sealed) throw new Error('Document not found.');
    const key = await this.key();
    const meta = await unseal<DocumentMeta>(key, 'documents', id, row.sealed);
    if (patch.targetName !== undefined) meta.targetName = patch.targetName.trim().slice(0, 200);
    const next: DocumentRow = { ...row, category: patch.category ?? row.category, caseId: patch.caseId ?? row.caseId, sealed: await seal(key, 'documents', id, meta) };
    await db.documents.put(next);
    const { sealed: _s, ...rest } = next;
    return { ...rest, meta };
  }

  async remove(id: string): Promise<void> {
    const db = this.db();
    await db.transaction('rw', db.documents, db.documentBlobs, db.extractedFields, async () => {
      await db.documents.delete(id);
      await db.documentBlobs.delete(id);
      await db.extractedFields.where('documentId').equals(id).delete();
    });
    await logActivity(db, 'docready', 'delete', id);
  }
}

let shared: Documents | undefined;
export function getDocuments(): Documents {
  shared ??= new Documents();
  return shared;
}
