/** Saved institution checklists, in plaintext settings (no client data). */
import { uuid } from '../../lib/encoding';
import { getDb, type ArgesDb } from '../../repositories/db';
import { CATEGORIES } from './classify';
import { DEFAULT_TEMPLATE, type ChecklistTemplate } from './checklist';

const KEY = 'docready.checklists';

function clean(t: ChecklistTemplate): ChecklistTemplate {
  const institution = t.institution.trim().slice(0, 200);
  if (!institution) throw new Error('Give the checklist a name.');
  const naming = t.naming.trim().slice(0, 200) || '{clientId}_{category}';
  if (!t.formats.length) throw new Error('Allow at least one file format.');
  return {
    id: t.id || uuid(),
    institution,
    required: t.required.filter((c) => CATEGORIES.includes(c)),
    naming,
    formats: t.formats,
    maxBytes: Math.max(0, Math.round(t.maxBytes)),
    maxPages: Math.max(0, Math.round(t.maxPages)),
  };
}

export async function listChecklists(db: ArgesDb = getDb()): Promise<ChecklistTemplate[]> {
  const v = (await db.settings.get(KEY))?.value as ChecklistTemplate[] | undefined;
  return Array.isArray(v) && v.length ? v : [DEFAULT_TEMPLATE];
}

export async function saveChecklist(t: ChecklistTemplate, db: ArgesDb = getDb()): Promise<ChecklistTemplate> {
  const next = clean(t);
  const all = await listChecklists(db);
  const i = all.findIndex((x) => x.id === next.id);
  if (i >= 0) all[i] = next;
  else all.push(next);
  await db.settings.put({ key: KEY, value: all });
  return next;
}

export async function deleteChecklist(id: string, db: ArgesDb = getDb()): Promise<void> {
  const all = (await listChecklists(db)).filter((x) => x.id !== id);
  await db.settings.put({ key: KEY, value: all.length ? all : [DEFAULT_TEMPLATE] });
}
