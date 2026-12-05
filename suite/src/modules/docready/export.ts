/** Export of selected documents as a ZIP with a manifest (spec §4.2). Sources are read, never changed. */
import JSZip from 'jszip';
import { CATEGORY_LABELS } from './classify';
import { evaluateChecklist, targetBase, uniqueNames, withExt, type ChecklistTemplate } from './checklist';
import type { DocumentItem } from './documents';

export interface ExportEntry {
  doc: DocumentItem;
  fileName: string;
}

/** Final file names for the chosen documents: custom target name, else the checklist rule; always unique. */
export function exportNames(docs: DocumentItem[], t: ChecklistTemplate, who: { clientId: string; family?: string; given?: string }): ExportEntry[] {
  const perCat = new Map<string, number>();
  const raw = docs.map((d) => {
    const n = (perCat.get(d.category) ?? 0) + 1;
    perCat.set(d.category, n);
    const base = d.meta.targetName?.trim() || targetBase(t, { ...who, category: d.category, n });
    return withExt(base.replace(/\.(pdf|jpe?g|png)$/i, ''), d.meta.kind);
  });
  const names = uniqueNames(raw);
  return docs.map((doc, i) => ({ doc, fileName: names[i]! }));
}

export function manifestText(entries: ExportEntry[], all: DocumentItem[], t: ChecklistTemplate, who: { clientId: string; name: string }, at = new Date()): string {
  const status = evaluateChecklist(
    all.map((d) => ({ id: d.id, category: d.category, kind: d.meta.kind, size: d.meta.size, pages: d.meta.pages })),
    t,
  );
  const lines = [
    `ARGES DocReady export`,
    `Client: ${who.name} (${who.clientId})`,
    `Checklist: ${t.institution}`,
    `Created: ${at.toISOString()}`,
    '',
    'Checklist:',
    ...status.categories.map((c) => `  [${c.ok ? 'x' : ' '}] ${c.label}${c.ok ? '' : c.count ? ' (present but does not meet the rules)' : ' (missing)'}`),
    `  Status: ${status.complete ? 'complete' : 'INCOMPLETE'}`,
    '',
    'Files:',
    ...entries.map((e) => `  ${e.fileName}  ${CATEGORY_LABELS[e.doc.category]}  ${e.doc.meta.pages} page(s)  ${e.doc.meta.size} bytes  sha256 ${e.doc.meta.sha256}`),
    '',
  ];
  return lines.join('\n');
}

export async function buildZip(entries: ExportEntry[], read: (id: string) => Promise<Uint8Array>, manifest: string): Promise<Blob> {
  const zip = new JSZip();
  for (const e of entries) zip.file(e.fileName, await read(e.doc.id), { binary: true, date: new Date(e.doc.createdAt) });
  zip.file('manifest.txt', manifest);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
