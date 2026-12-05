/**
 * Turns a mapped sheet into an import plan: one entry per data row with the
 * normalized client data, the original values, problems found, and any
 * existing client it may duplicate. Nothing is written here.
 */
import { CANONICAL_FIELDS, ClientDataSchema, type CanonicalKey, type ClientData, type CustomField } from '../../schemas/records';
import type { Client } from '../../repositories/repos';
import { parseDate, type DateOrder } from './dates';
import { isDateTarget, type ColumnMapping } from './mapping';
import type { Cell, SheetTable } from './table';

export type RowAction = 'new' | 'merge' | 'skip';

export interface RowIssue {
  severity: 'error' | 'warning';
  column?: number;
  message: string;
}

export interface FieldChange {
  key: string;
  label: string;
  from: string;
  to: string;
}

export interface PlannedRow {
  /** 1-based row number in the sheet, as the user sees it. */
  rowNumber: number;
  externalId: string;
  idGenerated: boolean;
  data: ClientData;
  issues: RowIssue[];
  duplicate?: { clientId: string; externalId: string; displayName: string; reason: 'id' | 'email' | 'passport'; updatedAt: string };
  changes: FieldChange[];
  allowed: RowAction[];
  action: RowAction;
}

export interface ImportPlan {
  headers: string[];
  rows: PlannedRow[];
}

export interface PlanInput {
  table: SheetTable;
  /** 0-based index of the header row. */
  headerRow: number;
  mapping: ColumnMapping;
  /** Chosen order per date column (column index → order). */
  dateOrders: Record<number, DateOrder | null>;
  generateIds: boolean;
  existing: Client[];
  today?: Date;
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const LABELS: Record<string, string> = Object.fromEntries(CANONICAL_FIELDS.map((f) => [f.key, f.label]));

export function headersOf(table: SheetTable, headerRow: number): string[] {
  return (table.rows[headerRow] ?? []).map((c, i) => collapse(c.text) || `Column ${i + 1}`);
}

function normalizeValue(key: CanonicalKey, text: string): string {
  if (key === 'passportNumber') return text.replace(/\s+/g, '').toUpperCase();
  if (key === 'email') return text.trim().toLowerCase();
  return collapse(text);
}

export function buildPlan(input: PlanInput): ImportPlan {
  const { table, headerRow, mapping } = input;
  const headers = headersOf(table, headerRow);
  const today = input.today ?? new Date();
  const stamp = today.toISOString().slice(0, 10).replace(/-/g, '');
  const takenIds = new Set(input.existing.map((c) => c.externalId.toLowerCase()));
  const byId = new Map(input.existing.map((c) => [c.externalId.toLowerCase(), c]));
  const byEmail = new Map(input.existing.filter((c) => c.data.email).map((c) => [c.data.email!.toLowerCase(), c]));
  const byPassport = new Map(input.existing.filter((c) => c.data.passportNumber).map((c) => [c.data.passportNumber!.replace(/\s+/g, '').toUpperCase(), c]));
  const seenInFile = new Map<string, number>();
  let generated = 0;
  const rows: PlannedRow[] = [];

  for (let r = headerRow + 1; r < table.rows.length; r++) {
    const cells = table.rows[r] ?? [];
    if (cells.every((c) => c.kind === 'empty' || !c.text.trim())) continue;
    const issues: RowIssue[] = [];
    const values: Partial<Record<CanonicalKey, string>> = {};
    const originals: Record<string, string> = {};
    const custom: CustomField[] = [];
    let externalId = '';

    mapping.forEach((m, col) => {
      if (m.kind === 'ignore') return;
      const cell: Cell = cells[col] ?? { text: '', kind: 'empty' };
      const header = headers[col] ?? `Column ${col + 1}`;
      if (cell.kind === 'formula-no-value') {
        issues.push({ severity: 'error', column: col, message: `“${header}” is a formula with no saved result. Open the file in Excel, save it, and import again.` });
        return;
      }
      if (cell.kind === 'error') {
        issues.push({ severity: 'error', column: col, message: `“${header}” contains a spreadsheet error (${cell.text}).` });
        return;
      }
      const raw = cell.text;
      if (m.kind === 'externalId') {
        externalId = collapse(raw);
        return;
      }
      let value: string;
      if (isDateTarget(m)) {
        if (cell.kind === 'date') value = cell.iso ?? '';
        else if (!raw.trim()) value = '';
        else {
          const order = input.dateOrders[col] ?? null;
          const parsed = parseDate(raw, order);
          if (parsed === null) {
            issues.push({
              severity: 'error',
              column: col,
              message: order || /^\s*\d{4}-/.test(raw) ? `“${raw}” in “${header}” is not a valid date.` : `Choose how dates in “${header}” are written before importing.`,
            });
            return;
          }
          value = parsed;
        }
      } else if (m.kind === 'field') {
        value = normalizeValue(m.key, raw);
      } else {
        value = collapse(raw);
        if (m.type === 'number' && value && !/^-?\d+(\.\d+)?$/.test(value)) {
          issues.push({ severity: 'warning', column: col, message: `“${value}” in “${header}” is not a number; it is kept as text.` });
        }
      }
      if (m.kind === 'field') {
        values[m.key] = value;
        if (raw !== value && raw !== '') originals[m.key] = raw;
      } else if (m.kind === 'custom') {
        const key = `custom.${m.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
        custom.push({ key, label: m.label.trim(), type: m.type, value });
        if (raw !== value && raw !== '') originals[key] = raw;
      }
    });

    let idGenerated = false;
    if (!externalId && input.generateIds) {
      do {
        generated++;
        externalId = `IMP-${stamp}-${String(generated).padStart(3, '0')}`;
      } while (takenIds.has(externalId.toLowerCase()) || seenInFile.has(externalId.toLowerCase()));
      idGenerated = true;
    }
    if (!externalId) issues.push({ severity: 'error', message: 'This row has no client ID.' });
    const prior = seenInFile.get(externalId.toLowerCase());
    if (externalId && prior !== undefined) issues.push({ severity: 'error', message: `Client ID ${externalId} is also used on row ${prior}.` });
    if (externalId) seenInFile.set(externalId.toLowerCase(), r + 1);

    // Names: never split or join beyond the obvious display label.
    const displayName = values.fullName || [values.givenName, values.familyName].filter(Boolean).join(' ');
    if (!displayName) issues.push({ severity: 'error', message: 'This row has no name.' });

    const draft: Record<string, unknown> = { displayName: displayName || '?' };
    for (const [k, v] of Object.entries(values)) if (v) draft[k] = v;
    if (custom.some((c) => c.value)) draft.custom = custom.filter((c) => c.value);
    if (Object.keys(originals).length) draft.originals = originals;
    const parsed = ClientDataSchema.safeParse(draft);
    if (!parsed.success) issues.push({ severity: 'error', message: `Some values are too long or invalid (${parsed.error.issues[0]?.path.join('.') ?? 'value'}).` });
    const data = parsed.success ? parsed.data : (draft as ClientData);

    let duplicate: PlannedRow['duplicate'];
    const idMatch = externalId ? byId.get(externalId.toLowerCase()) : undefined;
    const emailMatch = data.email ? byEmail.get(data.email.toLowerCase()) : undefined;
    const passMatch = data.passportNumber ? byPassport.get(data.passportNumber) : undefined;
    const match = idMatch ?? passMatch ?? emailMatch;
    if (match) {
      duplicate = {
        clientId: match.id,
        externalId: match.externalId,
        displayName: match.data.displayName,
        reason: idMatch ? 'id' : passMatch ? 'passport' : 'email',
        updatedAt: match.updatedAt,
      };
    }
    const changes = match ? diff(match.data, data) : [];
    const blocked = issues.some((i) => i.severity === 'error');
    const allowed: RowAction[] = blocked ? ['skip'] : !duplicate ? ['new', 'skip'] : duplicate.reason === 'id' ? ['merge', 'skip'] : ['new', 'merge', 'skip'];
    rows.push({ rowNumber: r + 1, externalId, idGenerated, data, issues, duplicate, changes, allowed, action: blocked || duplicate ? 'skip' : 'new' });
  }
  return { headers, rows };
}

/** Incoming non-empty values replace existing ones; custom fields merge by key. */
export function mergeData(existing: ClientData, incoming: ClientData): ClientData {
  const out: ClientData = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (k === 'custom' || k === 'originals' || k === 'displayName') continue;
    if (typeof v === 'string' && v) (out as Record<string, unknown>)[k] = v;
  }
  if (incoming.custom?.length) {
    const map = new Map((existing.custom ?? []).map((c) => [c.key, c]));
    for (const c of incoming.custom) map.set(c.key, c);
    out.custom = [...map.values()];
  }
  if (incoming.originals) out.originals = { ...existing.originals, ...incoming.originals };
  if (incoming.fullName || incoming.givenName || incoming.familyName) out.displayName = incoming.displayName;
  return out;
}

function diff(existing: ClientData, incoming: ClientData): FieldChange[] {
  const merged = mergeData(existing, incoming);
  const changes: FieldChange[] = [];
  for (const f of CANONICAL_FIELDS) {
    const from = existing[f.key] ?? '';
    const to = merged[f.key] ?? '';
    if (from !== to) changes.push({ key: f.key, label: LABELS[f.key] ?? f.key, from, to });
  }
  for (const c of incoming.custom ?? []) {
    const from = existing.custom?.find((x) => x.key === c.key)?.value ?? '';
    if (from !== c.value) changes.push({ key: c.key, label: c.label, from, to: c.value });
  }
  return changes;
}

export function planCounts(plan: ImportPlan): { total: number; create: number; merge: number; skip: number; errors: number; duplicates: number } {
  const rows = plan.rows;
  return {
    total: rows.length,
    create: rows.filter((r) => r.action === 'new').length,
    merge: rows.filter((r) => r.action === 'merge').length,
    skip: rows.filter((r) => r.action === 'skip').length,
    errors: rows.filter((r) => r.issues.some((i) => i.severity === 'error')).length,
    duplicates: rows.filter((r) => r.duplicate).length,
  };
}
