/**
 * DeskFlow workspaces (spec §4.7, §5). A workspace is an ordered list of
 * saved links for one client (and optionally one case). Visible: id,
 * clientId, caseId, archived, updatedAt. The name, links, notes, status note
 * and last-opened time are sealed.
 *
 * Archiving hides a workspace; it never touches the client. Live tab ids are
 * not stored here: they live in chrome.storage.session (see tabs.ts) because
 * they are only valid until the browser restarts.
 */
import { nowIso, uuid } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb, type GenericRow } from '../../repositories/db';
import { seal, unseal } from '../../repositories/sealed';
import { getVault, type Vault } from '../../security/vault';
import { cleanLink, displayTitle, InvalidLink, LINK_CATEGORIES, MAX_LINKS, parseHttpUrl, type LinkCategory, type SavedLink } from './links';

export interface WorkspaceBody {
  name: string;
  links: SavedLink[];
  notes: string;
  /** Free-text status the user writes, e.g. "Waiting for offer letter". */
  statusNote: string;
  lastOpenedAt: string;
}

export interface Workspace extends WorkspaceBody {
  id: string;
  clientId: string;
  caseId: string;
  archived: boolean;
  updatedAt: string;
}

interface WorkspaceRow extends GenericRow {
  clientId: string;
  caseId: string;
  archived: boolean;
  updatedAt: string;
}

export interface LinkInput {
  url: string;
  title?: string;
  category?: LinkCategory;
  /** Keep token-like parts the cleaner would remove. Only after the user reviewed them. */
  keepSensitive?: boolean;
}

const CATS = new Set(LINK_CATEGORIES.map((c) => c.id));

/** Validates and cleans one link. Exceptions (keepSensitive) still must be http(s). */
export function prepareLink(input: LinkInput, id: string = uuid()): SavedLink {
  const category: LinkCategory = input.category && CATS.has(input.category) ? input.category : 'other';
  if (input.keepSensitive) {
    const u = parseHttpUrl(input.url);
    return { id, url: u.toString(), title: displayTitle(input.title, u.toString()), category, keepsSensitive: true };
  }
  const { url } = cleanLink(input.url);
  return { id, url, title: displayTitle(input.title, url), category };
}

export class Workspaces {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
  ) {}

  private key() {
    return this.vault().getKey();
  }

  private async toItem(r: WorkspaceRow): Promise<Workspace> {
    const body = await unseal<WorkspaceBody>(await this.key(), 'workspaces', r.id, r.sealed!);
    return { id: r.id, clientId: r.clientId, caseId: r.caseId, archived: !!r.archived, updatedAt: r.updatedAt, ...body };
  }

  async list(opts: { clientId?: string; includeArchived?: boolean } = {}): Promise<Workspace[]> {
    const t = this.db().workspaces;
    const rows = (opts.clientId ? await t.where('clientId').equals(opts.clientId).toArray() : await t.toArray()) as WorkspaceRow[];
    const items = await Promise.all(rows.filter((r) => opts.includeArchived || !r.archived).map((r) => this.toItem(r)));
    return items.sort((a, b) => (b.lastOpenedAt || b.updatedAt).localeCompare(a.lastOpenedAt || a.updatedAt));
  }

  async get(id: string): Promise<Workspace> {
    const r = (await this.db().workspaces.get(id)) as WorkspaceRow | undefined;
    if (!r?.sealed) throw new Error('Workspace not found.');
    return this.toItem(r);
  }

  private async write(ws: Workspace): Promise<Workspace> {
    const db = this.db();
    if (!(await db.clients.get(ws.clientId))) throw new Error('That client no longer exists.');
    if (ws.caseId) {
      const c = await db.cases.get(ws.caseId);
      if (!c || c.clientId !== ws.clientId) throw new Error('That case does not belong to this client.');
    }
    if (ws.links.length > MAX_LINKS) throw new Error(`A workspace can hold up to ${MAX_LINKS} links.`);
    const body: WorkspaceBody = {
      name: ws.name.trim().slice(0, 200) || 'Workspace',
      links: ws.links,
      notes: ws.notes.slice(0, 20_000),
      statusNote: ws.statusNote.slice(0, 500),
      lastOpenedAt: ws.lastOpenedAt,
    };
    const updatedAt = nowIso();
    const row: WorkspaceRow = { id: ws.id, clientId: ws.clientId, caseId: ws.caseId, archived: ws.archived, updatedAt, sealed: await seal(await this.key(), 'workspaces', ws.id, body) };
    await db.workspaces.put(row);
    return { ...ws, ...body, updatedAt };
  }

  async create(input: { clientId: string; caseId?: string; name: string; links?: LinkInput[]; notes?: string }): Promise<Workspace> {
    const ws: Workspace = {
      id: uuid(),
      clientId: input.clientId,
      caseId: input.caseId ?? '',
      archived: false,
      updatedAt: '',
      name: input.name,
      links: (input.links ?? []).map((l) => prepareLink(l)),
      notes: input.notes ?? '',
      statusNote: '',
      lastOpenedAt: '',
    };
    const out = await this.write(ws);
    await logActivity(this.db(), 'deskflow', 'create', ws.id);
    return out;
  }

  async update(id: string, patch: Partial<Pick<Workspace, 'name' | 'notes' | 'statusNote' | 'caseId' | 'links'>>): Promise<Workspace> {
    const cur = await this.get(id);
    return this.write({ ...cur, ...patch });
  }

  /** Adds links, skipping any whose cleaned address is already saved. Returns how many were added. */
  async addLinks(id: string, inputs: LinkInput[]): Promise<{ workspace: Workspace; added: number; skipped: number; invalid: string[] }> {
    const cur = await this.get(id);
    const have = new Set(cur.links.map((l) => l.url));
    const links = [...cur.links];
    let added = 0;
    let skipped = 0;
    const invalid: string[] = [];
    for (const input of inputs) {
      let l: SavedLink;
      try {
        l = prepareLink(input);
      } catch (e) {
        if (e instanceof InvalidLink) {
          invalid.push(input.url.slice(0, 80));
          continue;
        }
        throw e;
      }
      if (have.has(l.url)) {
        skipped++;
        continue;
      }
      have.add(l.url);
      links.push(l);
      added++;
    }
    const workspace = await this.write({ ...cur, links });
    return { workspace, added, skipped, invalid };
  }

  async removeLink(id: string, linkId: string): Promise<Workspace> {
    const cur = await this.get(id);
    return this.write({ ...cur, links: cur.links.filter((l) => l.id !== linkId) });
  }

  async moveLink(id: string, linkId: string, delta: -1 | 1): Promise<Workspace> {
    const cur = await this.get(id);
    const links = [...cur.links];
    const i = links.findIndex((l) => l.id === linkId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= links.length) return cur;
    [links[i], links[j]] = [links[j]!, links[i]!];
    return this.write({ ...cur, links });
  }

  async setLink(id: string, linkId: string, patch: Partial<Pick<SavedLink, 'title' | 'category'>>): Promise<Workspace> {
    const cur = await this.get(id);
    const links = cur.links.map((l) =>
      l.id === linkId ? { ...l, title: patch.title !== undefined ? displayTitle(patch.title, l.url) : l.title, category: patch.category && CATS.has(patch.category) ? patch.category : l.category } : l,
    );
    return this.write({ ...cur, links });
  }

  async markOpened(id: string): Promise<Workspace> {
    const cur = await this.get(id);
    const out = await this.write({ ...cur, lastOpenedAt: nowIso() });
    await logActivity(this.db(), 'deskflow', 'restore', id);
    return out;
  }

  /** Archive or unarchive. Never deletes the client or anything it owns. */
  async setArchived(id: string, archived: boolean): Promise<Workspace> {
    const cur = await this.get(id);
    const out = await this.write({ ...cur, archived });
    await logActivity(this.db(), 'deskflow', archived ? 'archive' : 'unarchive', id);
    return out;
  }

  async remove(id: string): Promise<void> {
    await this.db().workspaces.delete(id);
    await logActivity(this.db(), 'deskflow', 'delete', id);
  }
}

let shared: Workspaces | undefined;
export function getWorkspaces(): Workspaces {
  shared ??= new Workspaces();
  return shared;
}
