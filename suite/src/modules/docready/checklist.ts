/**
 * Institution checklists (spec §4.2): required categories, naming scheme,
 * allowed formats, size and page limits. Templates hold no client data and are
 * kept in plaintext settings.
 */
import type { DocumentCategory } from '../../repositories/db';
import { CATEGORY_LABELS } from './classify';
import { EXT, type FileKind } from './files';

export interface ChecklistTemplate {
  id: string;
  institution: string;
  required: DocumentCategory[];
  /** e.g. "{clientId}_{category}" — tokens: {clientId} {family} {given} {category} {n} */
  naming: string;
  formats: FileKind[];
  /** Per file; 0 = no limit. */
  maxBytes: number;
  /** Per file; 0 = no limit. */
  maxPages: number;
}

export const DEFAULT_TEMPLATE: ChecklistTemplate = {
  id: 'default',
  institution: 'General application',
  required: ['passport', 'transcript', 'certificate', 'photo'],
  naming: '{clientId}_{category}',
  formats: ['pdf', 'jpeg', 'png'],
  maxBytes: 5 * 1024 * 1024,
  maxPages: 0,
};

export interface DocFacts {
  id: string;
  category: DocumentCategory;
  kind: FileKind;
  size: number;
  pages: number;
  selected?: boolean;
}

export interface DocProblems {
  id: string;
  problems: string[];
}

export function docProblems(d: DocFacts, t: ChecklistTemplate): string[] {
  const out: string[] = [];
  if (d.category === 'unsorted') out.push('Choose a category.');
  if (!t.formats.includes(d.kind)) out.push(`${d.kind.toUpperCase()} is not accepted (allowed: ${t.formats.map((f) => f.toUpperCase()).join(', ')}).`);
  if (t.maxBytes && d.size > t.maxBytes) out.push(`Larger than ${(t.maxBytes / 1024 / 1024).toFixed(1)} MB.`);
  if (t.maxPages && d.pages > t.maxPages) out.push(`More than ${t.maxPages} page${t.maxPages === 1 ? '' : 's'}.`);
  return out;
}

export interface ChecklistStatus {
  complete: boolean;
  categories: { category: DocumentCategory; label: string; count: number; ok: boolean }[];
  docs: DocProblems[];
}

export function evaluateChecklist(docs: DocFacts[], t: ChecklistTemplate): ChecklistStatus {
  const per = docs.map((d) => ({ id: d.id, problems: docProblems(d, t) }));
  const categories = t.required.map((c) => {
    const inCat = docs.filter((d) => d.category === c);
    const good = inCat.filter((d) => per.find((p) => p.id === d.id)!.problems.length === 0);
    return { category: c, label: CATEGORY_LABELS[c], count: inCat.length, ok: good.length > 0 };
  });
  return { complete: categories.every((c) => c.ok), categories, docs: per };
}

const safe = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

export function targetBase(t: ChecklistTemplate, v: { clientId: string; family?: string; given?: string; category: DocumentCategory; n?: number }): string {
  const out = t.naming
    .replace(/\{clientId\}/g, safe(v.clientId))
    .replace(/\{family\}/g, safe(v.family ?? ''))
    .replace(/\{given\}/g, safe(v.given ?? ''))
    .replace(/\{category\}/g, safe(v.category === 'unsorted' ? 'Document' : (CATEGORY_LABELS[v.category] ?? v.category)))
    .replace(/\{n\}/g, String(v.n ?? 1));
  return safe(out) || 'document';
}

/** Adds _2, _3 … so no two files in one export share a name. Case-insensitive, like Windows and macOS. */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n) => {
    const dot = n.lastIndexOf('.');
    const stem = dot > 0 ? n.slice(0, dot) : n;
    const ext = dot > 0 ? n.slice(dot) : '';
    let candidate = n;
    for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${stem}_${i}${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function withExt(base: string, kind: FileKind): string {
  return `${base}.${EXT[kind]}`;
}
