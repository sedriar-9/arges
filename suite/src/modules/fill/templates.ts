/**
 * Site templates (spec §4.3): which page field holds which client field, keyed
 * by origin and path pattern. They hold selectors, page labels, target field
 * names and date formats only, never client values, and they are not linked
 * to any client, so a mapping taught once is reused for every client.
 * Stored unencrypted on purpose (see docs/privacy/visible-indexes.md).
 */
import { nowIso, uuid } from '../../lib/encoding';
import { getDb, type ArgesDb } from '../../repositories/db';
import { logActivity } from '../../repositories/activity';
import type { FieldTemplate, FieldTemplateMapping } from './match';

export async function findTemplate(origin: string, pathPattern: string, db: ArgesDb = getDb()): Promise<FieldTemplate | null> {
  const row = await db.fieldTemplates.where('[origin+pathPattern]').equals([origin, pathPattern]).first();
  return (row as unknown as FieldTemplate | undefined) ?? null;
}

export async function listTemplates(db: ArgesDb = getDb()): Promise<FieldTemplate[]> {
  const rows = (await db.fieldTemplates.toArray()) as unknown as FieldTemplate[];
  return rows.sort((a, b) => a.origin.localeCompare(b.origin) || a.pathPattern.localeCompare(b.pathPattern));
}

/** Creates the template for this page, or replaces its mappings as a new version. */
export async function saveTemplate(origin: string, pathPattern: string, mappings: FieldTemplateMapping[], db: ArgesDb = getDb()): Promise<FieldTemplate> {
  if (!/^https?:\/\/[^/]+$/.test(origin)) throw new Error('Templates can only be saved for web pages.');
  const now = nowIso();
  const tpl = await db.transaction('rw', db.fieldTemplates, async () => {
    const existing = await findTemplate(origin, pathPattern, db);
    const next: FieldTemplate = existing
      ? { ...existing, version: existing.version + 1, mappings, verifiedAt: now, updatedAt: now }
      : { id: uuid(), origin, pathPattern, version: 1, mappings, verifiedAt: now, createdAt: now, updatedAt: now };
    await db.fieldTemplates.put(next as never);
    return next;
  });
  await logActivity(db, 'sheetflow', 'template.save', tpl.id);
  return tpl;
}

export async function deleteTemplate(id: string, db: ArgesDb = getDb()): Promise<void> {
  await db.fieldTemplates.delete(id);
  await logActivity(db, 'sheetflow', 'template.delete', id);
}
