/**
 * Stored DocMatch checks. Results, values and manual resolutions are sealed;
 * only id, clientId, caseId, ruleVersion and createdAt are visible (spec §5).
 */
import { nowIso, uuid } from '../../lib/encoding';
import { getDb, type ArgesDb } from '../../repositories/db';
import { logActivity } from '../../repositories/activity';
import { seal, unseal } from '../../repositories/sealed';
import type { SealedBox } from '../../security/crypto';
import { getVault, type Vault } from '../../security/vault';
import { DEFAULT_SETTINGS, RULE_VERSION, carryOverrides, type CheckSettings, type FormSource, type Override, type RuleResult } from './rules';

interface CheckRow {
  id: string;
  clientId: string;
  caseId: string;
  ruleVersion: string;
  createdAt: string;
  sealed: SealedBox;
}

interface CheckBody {
  results: RuleResult[];
  overrides: Override[];
  source: FormSource | null;
}

export interface Check extends CheckBody {
  id: string;
  clientId: string;
  caseId: string;
  ruleVersion: string;
  createdAt: string;
}

const SETTINGS_KEY = 'docmatch.settings';

export class Checks {
  constructor(
    private readonly db: () => ArgesDb = getDb,
    private readonly vault: () => Vault = getVault,
  ) {}

  private table() {
    return this.db().checks as unknown as import('dexie').Table<CheckRow, string>;
  }

  private async open(row: CheckRow): Promise<Check> {
    const body = await unseal<CheckBody>(await this.vault().getKey(), 'checks', row.id, row.sealed);
    const { sealed: _s, ...rest } = row;
    return { ...rest, ...body };
  }

  async list(clientId: string): Promise<Check[]> {
    const rows = await this.table().where('clientId').equals(clientId).toArray();
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return Promise.all(rows.map((r) => this.open(r)));
  }

  async latest(clientId: string): Promise<Check | null> {
    return (await this.list(clientId))[0] ?? null;
  }

  /** Saves a new check; manual resolutions of unchanged results are carried forward. */
  async save(input: { clientId: string; caseId?: string; results: RuleResult[]; source: FormSource | null }): Promise<Check> {
    const client = await this.db().clients.get(input.clientId);
    if (!client) throw new Error('Client not found.');
    const prev = await this.latest(input.clientId);
    const body: CheckBody = { results: input.results, overrides: carryOverrides(input.results, prev?.overrides ?? []), source: input.source };
    const row: CheckRow = { id: uuid(), clientId: input.clientId, caseId: input.caseId ?? '', ruleVersion: RULE_VERSION, createdAt: nowIso(), sealed: undefined as never };
    row.sealed = await seal(await this.vault().getKey(), 'checks', row.id, body);
    await this.table().add(row);
    await logActivity(this.db(), 'docmatch', 'check', row.id);
    return this.open(row);
  }

  /** Marks one result as resolved by a person, with a reason. */
  async resolve(checkId: string, ruleId: string, reason: string): Promise<Check> {
    const why = reason.trim();
    if (why.length < 3) throw new Error('Give a reason for resolving this by hand.');
    const row = await this.table().get(checkId);
    if (!row) throw new Error('Check not found.');
    const check = await this.open(row);
    const result = check.results.find((r) => r.id === ruleId);
    if (!result) throw new Error('Unknown check.');
    const overrides = [...check.overrides.filter((o) => o.ruleId !== ruleId), { ruleId, fp: result.fp, reason: why.slice(0, 500), at: nowIso() }];
    const body: CheckBody = { results: check.results, overrides, source: check.source };
    const next: CheckRow = { ...row, sealed: await seal(await this.vault().getKey(), 'checks', row.id, body) };
    await this.table().put(next);
    await logActivity(this.db(), 'docmatch', 'resolve', row.id);
    return this.open(next);
  }

  async unresolve(checkId: string, ruleId: string): Promise<Check> {
    const row = await this.table().get(checkId);
    if (!row) throw new Error('Check not found.');
    const check = await this.open(row);
    const body: CheckBody = { results: check.results, overrides: check.overrides.filter((o) => o.ruleId !== ruleId), source: check.source };
    const next: CheckRow = { ...row, sealed: await seal(await this.vault().getKey(), 'checks', row.id, body) };
    await this.table().put(next);
    return this.open(next);
  }

  async settings(): Promise<CheckSettings> {
    const row = await this.db().settings.get(SETTINGS_KEY);
    const v = row?.value as Partial<CheckSettings> | undefined;
    return {
      expiryMonths: typeof v?.expiryMonths === 'number' && v.expiryMonths >= 0 && v.expiryMonths <= 60 ? v.expiryMonths : DEFAULT_SETTINGS.expiryMonths,
      requiredFields: Array.isArray(v?.requiredFields) ? v.requiredFields.filter((x) => typeof x === 'string') : DEFAULT_SETTINGS.requiredFields,
    };
  }

  async saveSettings(s: CheckSettings): Promise<void> {
    const months = Math.round(s.expiryMonths);
    if (!(months >= 0 && months <= 60)) throw new Error('Use a number of months from 0 to 60.');
    await this.db().settings.put({ key: SETTINGS_KEY, value: { expiryMonths: months, requiredFields: s.requiredFields } });
  }
}

let shared: Checks | undefined;
export function getChecks(): Checks {
  shared ??= new Checks();
  return shared;
}

/** The latest OCR value per field from the client's documents, for the Document column. */
export async function documentObservations(clientId: string): Promise<import('./rules').DocumentObservation[]> {
  const { getExtracted } = await import('../ocr/extracted');
  const latest = await getExtracted().latestByField(clientId);
  return [...latest.values()].map((v) => ({ target: v.fieldKey, value: v.value, documentName: v.documentName, trusted: v.reviewState !== 'needs_review' }));
}
