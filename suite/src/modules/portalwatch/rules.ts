/**
 * PortalWatch storage (spec §4.8, §5). Visible in `watchRules`: id, clientId,
 * caseId, origin, enabled, interval, lastChecked, nextEligibleAt, health.
 * Sealed: label, page address (tokens stripped), selector, ignore options,
 * notify flag, baseline and last text. `watchEvents` keep id, ruleId,
 * observedAt, acknowledgedAt visible; the before/after text is sealed. Only
 * the last 20 events per rule are kept.
 */
import { nowIso, uuid } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb, type CaseStatus, type GenericRow } from '../../repositories/db';
import { seal, unseal } from '../../repositories/sealed';
import { getVault, type Vault } from '../../security/vault';
import { cleanLink } from '../deskflow/links';
import { clampInterval, DEFAULT_IGNORE, DEFAULT_INTERVAL_MIN, normalize, type IgnoreOptions, type RuleState, type StoredHealth } from './normalize';

export interface RuleBody extends RuleState {
  label: string;
  url: string;
  selector: string;
  ignore: IgnoreOptions;
  notify: boolean;
}

export interface WatchRule extends RuleBody {
  id: string;
  clientId: string;
  caseId: string;
  origin: string;
  enabled: boolean;
  interval: number;
  lastChecked: string;
  nextEligibleAt: number;
  health: StoredHealth;
}

interface RuleRow extends GenericRow {
  clientId: string;
  caseId: string;
  origin: string;
  enabled: boolean;
  interval: number;
  lastChecked: string;
  nextEligibleAt: number;
  health: StoredHealth;
}

export interface EventBody {
  before: string;
  after: string;
  suggestion: { status: CaseStatus; reason: string } | null;
}
export interface WatchEvent extends EventBody {
  id: string;
  ruleId: string;
  observedAt: string;
  acknowledgedAt: string;
}

export const EVENTS_PER_RULE = 20;

/** Stable, fast text fingerprint (FNV-1a, 52 bits) for comparing normalised snapshots. */
export function textHash(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x0100019d) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + (h2 & 0xfffff).toString(16).padStart(5, '0');
}

export class WatchRules {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
  ) {}

  private key() {
    return this.vault().getKey();
  }

  private async toRule(r: RuleRow): Promise<WatchRule> {
    const body = await unseal<RuleBody>(await this.key(), 'watchRules', r.id, r.sealed!);
    const { sealed: _s, ...rest } = r;
    return { ...(rest as Omit<RuleRow, 'sealed'>), ...body } as WatchRule;
  }

  async list(clientId?: string): Promise<WatchRule[]> {
    const t = this.db().watchRules;
    const rows = (clientId ? await t.where('clientId').equals(clientId).toArray() : await t.toArray()) as RuleRow[];
    return Promise.all(rows.map((r) => this.toRule(r)));
  }

  async get(id: string): Promise<WatchRule> {
    const r = (await this.db().watchRules.get(id)) as RuleRow | undefined;
    if (!r?.sealed) throw new Error('Watch rule not found.');
    return this.toRule(r);
  }

  async put(rule: WatchRule): Promise<WatchRule> {
    const db = this.db();
    if (!(await db.clients.get(rule.clientId))) throw new Error('That client no longer exists.');
    if (rule.caseId) {
      const c = await db.cases.get(rule.caseId);
      if (!c || c.clientId !== rule.clientId) throw new Error('That case does not belong to this client.');
    }
    const body: RuleBody = {
      label: rule.label.trim().slice(0, 200) || 'Status',
      url: rule.url,
      selector: rule.selector.slice(0, 1000),
      ignore: { timesAndDates: !!rule.ignore.timesAndDates, phrases: rule.ignore.phrases.map((p) => p.slice(0, 200)).filter((p) => p.trim()).slice(0, 20) },
      notify: rule.notify,
      baselineHash: rule.baselineHash,
      baselineText: rule.baselineText,
      lastHash: rule.lastHash,
      lastText: rule.lastText,
      failures: rule.failures,
    };
    const row: RuleRow = {
      id: rule.id,
      clientId: rule.clientId,
      caseId: rule.caseId,
      origin: rule.origin,
      enabled: rule.enabled,
      interval: clampInterval(rule.interval),
      lastChecked: rule.lastChecked,
      nextEligibleAt: rule.nextEligibleAt,
      health: rule.health,
      sealed: await seal(await this.key(), 'watchRules', rule.id, body),
    };
    await db.watchRules.put(row);
    return { ...rule, ...body, interval: row.interval };
  }

  async create(input: { clientId: string; caseId?: string; url: string; selector: string; label: string; interval?: number; notify?: boolean; ignore?: IgnoreOptions; initialText?: string }): Promise<WatchRule> {
    const { url } = cleanLink(input.url);
    if (!input.selector.trim()) throw new Error('Choose the area of the page to watch.');
    const ignore = input.ignore ?? DEFAULT_IGNORE;
    // The text seen when the rule is made is the baseline, so the first check can already spot a change.
    const base = input.initialText !== undefined ? normalize(input.initialText, ignore) : '';
    const baseHash = input.initialText !== undefined ? textHash(base) : '';
    const rule: WatchRule = {
      id: uuid(),
      clientId: input.clientId,
      caseId: input.caseId ?? '',
      origin: new URL(url).origin,
      enabled: true,
      interval: input.interval ?? DEFAULT_INTERVAL_MIN,
      lastChecked: '',
      nextEligibleAt: 0,
      health: 'new',
      label: input.label,
      url,
      selector: input.selector.trim(),
      ignore,
      notify: input.notify ?? true,
      baselineHash: baseHash,
      baselineText: base,
      lastHash: baseHash,
      lastText: base,
      failures: 0,
    };
    const out = await this.put(rule);
    await logActivity(this.db(), 'portalwatch', 'rule.create', rule.id);
    return out;
  }

  async update(id: string, patch: Partial<Pick<WatchRule, 'label' | 'interval' | 'notify' | 'ignore' | 'caseId' | 'selector' | 'enabled'>>): Promise<WatchRule> {
    const cur = await this.get(id);
    const next = { ...cur, ...patch };
    // A changed area or noise rule means the old baseline no longer applies.
    if ((patch.selector !== undefined && patch.selector !== cur.selector) || (patch.ignore && JSON.stringify(patch.ignore) !== JSON.stringify(cur.ignore))) {
      Object.assign(next, { baselineHash: '', baselineText: '', lastHash: '', lastText: '', health: 'new', nextEligibleAt: 0 });
    }
    if (patch.enabled === true && !cur.enabled) Object.assign(next, { nextEligibleAt: 0, failures: 0 });
    return this.put(next);
  }

  /** Makes the current text the new baseline (after the person reviewed a change). */
  async acceptCurrent(id: string): Promise<WatchRule> {
    const cur = await this.get(id);
    return this.put({ ...cur, baselineHash: cur.lastHash, baselineText: cur.lastText, health: cur.lastHash ? 'ok' : cur.health });
  }

  async remove(id: string): Promise<void> {
    const db = this.db();
    await db.transaction('rw', [db.watchRules, db.watchEvents], async () => {
      await db.watchEvents.where('ruleId').equals(id).delete();
      await db.watchRules.delete(id);
    });
    await logActivity(db, 'portalwatch', 'rule.delete', id);
  }

  // ---------- events ----------

  async addEvent(ruleId: string, body: EventBody): Promise<WatchEvent> {
    const db = this.db();
    const id = uuid();
    const observedAt = nowIso();
    await db.watchEvents.put({ id, ruleId, observedAt, acknowledgedAt: '', sealed: await seal(await this.key(), 'watchEvents', id, body) });
    const all = (await db.watchEvents.where('ruleId').equals(ruleId).toArray()).sort((a, b) => String(b.observedAt).localeCompare(String(a.observedAt)));
    if (all.length > EVENTS_PER_RULE) await db.watchEvents.bulkDelete(all.slice(EVENTS_PER_RULE).map((e) => e.id));
    await logActivity(db, 'portalwatch', 'change', ruleId);
    return { id, ruleId, observedAt, acknowledgedAt: '', ...body };
  }

  async events(opts: { ruleId?: string; unacknowledgedOnly?: boolean } = {}): Promise<WatchEvent[]> {
    const t = this.db().watchEvents;
    const rows = opts.ruleId ? await t.where('ruleId').equals(opts.ruleId).toArray() : await t.toArray();
    const key = await this.key();
    const out = await Promise.all(
      rows
        .filter((r) => !opts.unacknowledgedOnly || !r.acknowledgedAt)
        .map(async (r) => ({ id: r.id, ruleId: String(r.ruleId), observedAt: String(r.observedAt), acknowledgedAt: String(r.acknowledgedAt ?? ''), ...(await unseal<EventBody>(key, 'watchEvents', r.id, r.sealed!)) })),
    );
    return out.sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  }

  async unacknowledgedCount(): Promise<number> {
    return (await this.db().watchEvents.toArray()).filter((e) => !e.acknowledgedAt).length;
  }

  async acknowledge(eventId: string): Promise<void> {
    await this.db().watchEvents.update(eventId, { acknowledgedAt: nowIso() });
  }
}

let shared: WatchRules | undefined;
export function getWatchRules(): WatchRules {
  shared ??= new WatchRules();
  return shared;
}
