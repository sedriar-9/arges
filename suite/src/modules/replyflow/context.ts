/**
 * Builds the values a reply template can use for one client and case. Only
 * the allowlisted variables in template.ts are produced.
 */
import type { Case, Client } from '../../repositories/repos';
import { getRepos } from '../../repositories/repos';
import { CATEGORY_LABELS } from '../docready/classify';
import { evaluateChecklist, type ChecklistTemplate } from '../docready/checklist';
import { getDocuments } from '../docready/documents';
import { listChecklists } from '../docready/templates';
import type { Values } from './template';
import { readReplySettings, type ReplySettings } from './templates';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2027-01-31" -> "31 January 2027". Unambiguous in every country, unlike 01/02/2027. */
export function longDate(iso: string | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return '';
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : '';
}

export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const STATUS: Record<string, string> = {
  draft: 'draft',
  in_progress: 'in progress',
  submitted: 'submitted',
  awaiting: 'awaiting a decision',
  decided: 'decided',
  closed: 'closed',
};

export interface ValueInputs {
  client: Client;
  kase?: Case | null;
  /** Labels of documents still needed. */
  missingDocuments: string[];
  settings: ReplySettings;
  today?: Date;
}

export function buildValues({ client, kase, missingDocuments, settings, today }: ValueInputs): Values {
  const d = client.data;
  const fullName = d.fullName || [d.givenName, d.familyName].filter(Boolean).join(' ') || d.displayName;
  return {
    'client.fullName': fullName,
    'client.givenName': d.givenName || '',
    'client.familyName': d.familyName || '',
    'client.id': client.externalId,
    'client.email': d.email || '',
    'client.phone': d.phone || '',
    'client.program': d.program || '',
    'client.passportExpiry': longDate(d.passportExpiry),
    'case.institution': kase?.data.institution ?? '',
    'case.title': kase?.data.title ?? '',
    'case.reference': kase?.data.reference ?? '',
    'case.deadline': longDate(kase?.deadline),
    'case.status': kase ? (STATUS[kase.status] ?? kase.status) : '',
    'case.portalUrl': kase?.data.portalUrl ?? '',
    'case.missingDocuments': missingDocuments.map((m) => `- ${m}`).join('\n'),
    'agency.name': settings.agencyName,
    'agent.name': settings.agentName,
    today: longDate(todayIso(today)),
  };
}

/**
 * Documents still needed: the case's own checklist items that are not ticked;
 * when the case has no checklist, the DocReady checklist categories that have
 * no acceptable file yet.
 */
export function missingFor(kase: Case | null | undefined, docs: Parameters<typeof evaluateChecklist>[0], checklist: ChecklistTemplate): string[] {
  const items = kase?.data.checklist ?? [];
  if (items.length) return items.filter((i) => !i.done).map((i) => i.label.trim()).filter(Boolean);
  return evaluateChecklist(docs, checklist)
    .categories.filter((c) => !c.ok)
    .map((c) => CATEGORY_LABELS[c.category] ?? c.label);
}

export async function loadValues(clientId: string, caseId: string | null): Promise<{ values: Values; client: Client; kase: Case | null }> {
  const repos = getRepos();
  const client = await repos.getClient(clientId);
  const kase = caseId ? await repos.getCase(caseId).catch(() => null) : null;
  const docs = (await getDocuments().list(clientId)).map((d) => ({ id: d.id, category: d.category, kind: d.meta.kind, size: d.meta.size, pages: d.meta.pages }));
  const checklist = (await listChecklists())[0]!;
  const values = buildValues({ client, kase: kase && kase.clientId === clientId ? kase : null, missingDocuments: missingFor(kase, docs, checklist), settings: await readReplySettings() });
  return { values, client, kase };
}
