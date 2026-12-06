/**
 * ProcessBook SOPs (spec §4.6, §5). Visible in `sops`: id, version,
 * updatedAt. Title, tags, owner label and steps are sealed. Screenshots are
 * stored only after redaction, as encrypted PNGs in `sopImages`
 * (AAD `arges:sopImages:<id>:blob`); the unredacted capture is never written.
 */
import { nowIso, utf8, uuid } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb, type GenericRow } from '../../repositories/db';
import { seal, unseal } from '../../repositories/sealed';
import { decryptBytes, encryptBytes } from '../../security/crypto';
import { getVault, type Vault } from '../../security/vault';

export type StepKind = 'navigate' | 'click' | 'input' | 'choose' | 'manual';

export interface SopStep {
  id: string;
  kind: StepKind;
  title: string;
  instruction: string;
  /** Page address with sign-in tokens removed. */
  url: string;
  /** Short, generic hint such as `button "Continue"`; never a typed value. */
  selectorHint: string;
  timestamp: string;
  notes: string;
  imageId?: string;
}

export interface SopBody {
  title: string;
  tags: string[];
  ownerLabel: string;
  description: string;
  steps: SopStep[];
}

export interface Sop extends SopBody {
  id: string;
  version: number;
  updatedAt: string;
}

interface SopRow extends GenericRow {
  version: number;
  updatedAt: string;
}

export const MAX_STEPS = 200;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const imageAad = (id: string) => utf8.encode(`arges:sopImages:${id}:blob`);

export function isPng(b: Uint8Array): boolean {
  return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
}
export function isJpeg(b: Uint8Array): boolean {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function cleanBody(b: SopBody): SopBody {
  if (b.steps.length > MAX_STEPS) throw new Error(`A guide can have up to ${MAX_STEPS} steps.`);
  return {
    title: b.title.trim().slice(0, 200) || 'Untitled guide',
    tags: Array.from(new Set(b.tags.map((t) => t.trim().slice(0, 40)).filter(Boolean))).slice(0, 20),
    ownerLabel: b.ownerLabel.trim().slice(0, 100),
    description: b.description.slice(0, 5000),
    steps: b.steps.map((s) => ({
      id: s.id || uuid(),
      kind: s.kind,
      title: s.title.slice(0, 300),
      instruction: s.instruction.slice(0, 5000),
      url: s.url.slice(0, 2048),
      selectorHint: s.selectorHint.slice(0, 200),
      timestamp: s.timestamp,
      notes: s.notes.slice(0, 5000),
      ...(s.imageId ? { imageId: s.imageId } : {}),
    })),
  };
}

export class Sops {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
  ) {}

  private key() {
    return this.vault().getKey();
  }

  async list(): Promise<Sop[]> {
    const key = await this.key();
    const rows = (await this.db().sops.toArray()) as SopRow[];
    const out = await Promise.all(rows.map(async (r) => ({ id: r.id, version: r.version, updatedAt: r.updatedAt, ...(await unseal<SopBody>(key, 'sops', r.id, r.sealed!)) })));
    return out.sort((a, b) => a.title.localeCompare(b.title) || b.version - a.version);
  }

  async get(id: string): Promise<Sop> {
    const r = (await this.db().sops.get(id)) as SopRow | undefined;
    if (!r?.sealed) throw new Error('Guide not found.');
    return { id: r.id, version: r.version, updatedAt: r.updatedAt, ...(await unseal<SopBody>(await this.key(), 'sops', r.id, r.sealed)) };
  }

  private async write(id: string, version: number, body: SopBody): Promise<Sop> {
    const clean = cleanBody(body);
    const updatedAt = nowIso();
    await this.db().sops.put({ id, version, updatedAt, sealed: await seal(await this.key(), 'sops', id, clean) } as SopRow);
    return { id, version, updatedAt, ...clean };
  }

  async create(body: Partial<SopBody> & { title: string }): Promise<Sop> {
    const sop = await this.write(uuid(), 1, { tags: [], ownerLabel: '', description: '', steps: [], ...body });
    await logActivity(this.db(), 'processbook', 'create', sop.id);
    return sop;
  }

  /** Saves edits in place (same version). Images no longer referenced by any step are deleted. */
  async save(sop: Sop): Promise<Sop> {
    const out = await this.write(sop.id, sop.version, sop);
    await this.pruneImages(sop.id, out.steps);
    return out;
  }

  private async pruneImages(sopId: string, steps: SopStep[]): Promise<void> {
    const keep = new Set(steps.map((s) => s.imageId).filter(Boolean));
    const ids = (await this.db().sopImages.where('sopId').equals(sopId).primaryKeys()) as string[];
    const drop = ids.filter((i) => !keep.has(i));
    if (drop.length) await this.db().sopImages.bulkDelete(drop);
  }

  private async copy(id: string, title: (t: string) => string, version: (v: number) => number): Promise<Sop> {
    const src = await this.get(id);
    const newId = uuid();
    const steps: SopStep[] = [];
    for (const s of src.steps) {
      let imageId: string | undefined;
      if (s.imageId) imageId = await this.addImage(newId, await this.imageBytes(s.imageId));
      steps.push({ ...s, id: uuid(), ...(imageId ? { imageId } : { imageId: undefined }) });
    }
    return this.write(newId, version(src.version), { ...src, title: title(src.title), steps });
  }

  async duplicate(id: string): Promise<Sop> {
    const out = await this.copy(id, (t) => `Copy of ${t}`.slice(0, 200), () => 1);
    await logActivity(this.db(), 'processbook', 'duplicate', out.id);
    return out;
  }

  /** A new version is a separate copy with the same title and version + 1; the old one stays as it was. */
  async newVersion(id: string): Promise<Sop> {
    const out = await this.copy(id, (t) => t, (v) => v + 1);
    await logActivity(this.db(), 'processbook', 'version', out.id);
    return out;
  }

  /** Saves an imported guide (already validated by readSopFile) as a new guide. */
  async importGuide(imp: { body: SopBody & { version: number }; images: Map<number, Uint8Array<ArrayBuffer>> }): Promise<Sop> {
    const id = uuid();
    const steps: SopStep[] = [];
    for (const [i, s] of imp.body.steps.entries()) {
      const img = imp.images.get(i);
      steps.push({ ...s, id: uuid(), ...(img ? { imageId: await this.addImage(id, img) } : {}) });
    }
    const { version, ...body } = imp.body;
    const out = await this.write(id, version, { ...body, steps });
    await logActivity(this.db(), 'processbook', 'import', id);
    return out;
  }

  async remove(id: string): Promise<void> {
    const db = this.db();
    await db.transaction('rw', [db.sops, db.sopImages], async () => {
      await db.sopImages.where('sopId').equals(id).delete();
      await db.sops.delete(id);
    });
    await logActivity(db, 'processbook', 'delete', id);
  }

  // ---------- images (already redacted) ----------

  async addImage(sopId: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    if (!isPng(bytes) && !isJpeg(bytes)) throw new Error('Screenshots must be PNG or JPEG images.');
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('That image is too large (8 MB at most).');
    const id = uuid();
    await this.db().sopImages.put({ id, sopId, sealedBlob: await encryptBytes(await this.key(), bytes, imageAad(id)) });
    return id;
  }

  async imageBytes(id: string): Promise<Uint8Array<ArrayBuffer>> {
    const row = await this.db().sopImages.get(id);
    if (!row) throw new Error('The screenshot is missing.');
    return decryptBytes(await this.key(), row.sealedBlob, imageAad(id));
  }
}

let shared: Sops | undefined;
export function getSops(): Sops {
  shared ??= new Sops();
  return shared;
}
