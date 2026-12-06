/**
 * Reply templates (spec §4.9, §5). Stored in plaintext in `replyTemplates`:
 * they are agency wording with {{variables}}, never client data. Every save
 * bumps the version and keeps the previous ten versions. Message bodies sent
 * to clients are not stored.
 */
import { nowIso, uuid } from '../../lib/encoding';
import { logActivity } from '../../repositories/activity';
import { getDb, type ArgesDb } from '../../repositories/db';
import { parse } from './template';

export const REPLY_CATEGORIES = [
  { id: 'missing_documents', label: 'Missing documents' },
  { id: 'payment', label: 'Payment reminder' },
  { id: 'submitted', label: 'Application submitted' },
  { id: 'interview', label: 'Interview notice' },
  { id: 'offer', label: 'Offer received' },
  { id: 'follow_up', label: 'General follow-up' },
] as const;
export type ReplyCategory = (typeof REPLY_CATEGORIES)[number]['id'];
const CATS = new Set<string>(REPLY_CATEGORIES.map((c) => c.id));

export interface TemplateVersion {
  version: number;
  subject: string;
  body: string;
  savedAt: string;
}

export interface ReplyTemplate {
  id: string;
  title: string;
  category: ReplyCategory;
  version: number;
  subject: string;
  body: string;
  updatedAt: string;
  history: TemplateVersion[];
  builtIn?: boolean;
}

export const HISTORY_LIMIT = 10;

export const DEFAULT_TEMPLATES: Omit<ReplyTemplate, 'id' | 'version' | 'updatedAt' | 'history'>[] = [
  {
    title: 'Documents still needed',
    category: 'missing_documents',
    subject: 'Documents needed for your {{case.institution}} application',
    body: `Dear {{client.givenName}},

To complete your application to {{case.institution}}, we still need:
{{case.missingDocuments}}
{{#if case.deadline}}
Please send them before {{case.deadline}} so we can submit on time.{{/if}}

Kind regards,
{{agent.name}}
{{agency.name}}`,
    builtIn: true,
  },
  {
    title: 'Payment reminder',
    category: 'payment',
    subject: 'Payment reminder: {{case.institution}}',
    body: `Dear {{client.givenName}},

This is a reminder that the payment for your {{case.institution}} application is due{{#if case.deadline}} by {{case.deadline}}{{/if}}. Please let us know once it is paid, or contact us if you have any questions.

Kind regards,
{{agent.name}}
{{agency.name}}`,
    builtIn: true,
  },
  {
    title: 'Application submitted',
    category: 'submitted',
    subject: 'Your application to {{case.institution}} has been submitted',
    body: `Dear {{client.givenName}},

Good news: your application to {{case.institution}} was submitted on {{today}}.{{#if case.reference}} Your reference is {{case.reference}}.{{/if}}

We will let you know as soon as we hear back.

Kind regards,
{{agent.name}}
{{agency.name}}`,
    builtIn: true,
  },
  {
    title: 'Interview notice',
    category: 'interview',
    subject: 'Interview invitation from {{case.institution}}',
    body: `Dear {{client.givenName}},

{{case.institution}} has invited you to an interview. Please reply to confirm you are available, and we will help you prepare.{{#if case.reference}}

Application reference: {{case.reference}}{{/if}}

Kind regards,
{{agent.name}}
{{agency.name}}`,
    builtIn: true,
  },
  {
    title: 'Offer received',
    category: 'offer',
    subject: 'Offer from {{case.institution}}',
    body: `Dear {{client.givenName}},

Congratulations! {{case.institution}} has made you an offer{{#if client.program}} for {{client.program}}{{/if}}.{{#if case.deadline}} Please confirm your decision before {{case.deadline}}.{{/if}}

We will be in touch about the next steps.

Kind regards,
{{agent.name}}
{{agency.name}}`,
    builtIn: true,
  },
  {
    title: 'General follow-up',
    category: 'follow_up',
    subject: 'Following up on your application',
    body: `Dear {{client.givenName}},

I am following up on your application to {{case.institution}}. Please let me know if you have any questions or updates.

Kind regards,
{{agent.name}}
{{agency.name}}`,
    builtIn: true,
  },
];

export class ReplyTemplates {
  constructor(private readonly db: () => ArgesDb = getDb) {}

  private table() {
    return this.db().replyTemplates;
  }

  /** Lists templates, adding the built-in set the first time. */
  async list(): Promise<ReplyTemplate[]> {
    if ((await this.table().count()) === 0) await this.db().transaction('rw', this.table(), async () => {
      if ((await this.table().count()) === 0) await this.seed();
    });
    const rows = (await this.table().toArray()) as unknown as ReplyTemplate[];
    const order = REPLY_CATEGORIES.map((c) => c.id as string);
    return rows.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.title.localeCompare(b.title));
  }

  async get(id: string): Promise<ReplyTemplate> {
    const r = (await this.table().get(id)) as unknown as ReplyTemplate | undefined;
    if (!r) throw new Error('Template not found.');
    return r;
  }

  private async seed(): Promise<void> {
    const at = nowIso();
    await this.table().bulkPut(DEFAULT_TEMPLATES.map((t) => ({ ...t, id: uuid(), version: 1, updatedAt: at, history: [] })) as never[]);
  }

  /** Validates title, category and both template parts (unknown variables are rejected). */
  static check(input: { title: string; category: string; subject: string; body: string }): void {
    if (!input.title.trim()) throw new Error('Give the template a title.');
    if (!CATS.has(input.category)) throw new Error('Choose a category.');
    if (!input.body.trim()) throw new Error('The message body is empty.');
    parse(input.subject);
    parse(input.body);
  }

  async save(input: { id?: string; title: string; category: ReplyCategory; subject: string; body: string }): Promise<ReplyTemplate> {
    ReplyTemplates.check(input);
    const at = nowIso();
    const title = input.title.trim().slice(0, 200);
    const subject = input.subject.replace(/[\r\n]+/g, ' ').slice(0, 500);
    if (input.id) {
      const cur = await this.get(input.id);
      if (cur.title === title && cur.category === input.category && cur.subject === subject && cur.body === input.body) return cur;
      const history = [{ version: cur.version, subject: cur.subject, body: cur.body, savedAt: cur.updatedAt }, ...cur.history].slice(0, HISTORY_LIMIT);
      const next: ReplyTemplate = { ...cur, title, category: input.category, subject, body: input.body, version: cur.version + 1, updatedAt: at, history };
      await this.table().put(next as never);
      await logActivity(this.db(), 'replyflow', 'template.save', next.id);
      return next;
    }
    const t: ReplyTemplate = { id: uuid(), title, category: input.category, subject, body: input.body, version: 1, updatedAt: at, history: [] };
    await this.table().put(t as never);
    await logActivity(this.db(), 'replyflow', 'template.create', t.id);
    return t;
  }

  /** Brings back an older version as a new version (history is never rewritten). */
  async restoreVersion(id: string, version: number): Promise<ReplyTemplate> {
    const cur = await this.get(id);
    const old = cur.history.find((h) => h.version === version);
    if (!old) throw new Error('That version is no longer kept.');
    return this.save({ id, title: cur.title, category: cur.category, subject: old.subject, body: old.body });
  }

  async remove(id: string): Promise<void> {
    await this.table().delete(id);
    await logActivity(this.db(), 'replyflow', 'template.delete', id);
  }
}

let shared: ReplyTemplates | undefined;
export function getReplyTemplates(): ReplyTemplates {
  shared ??= new ReplyTemplates();
  return shared;
}

// ---------- agency details used by {{agency.name}} and {{agent.name}} ----------

const SETTINGS_KEY = 'replyflow.settings';
export interface ReplySettings {
  agencyName: string;
  agentName: string;
}

export async function readReplySettings(db: ArgesDb = getDb()): Promise<ReplySettings> {
  const v = (await db.settings.get(SETTINGS_KEY))?.value as Partial<ReplySettings> | undefined;
  return { agencyName: v?.agencyName ?? '', agentName: v?.agentName ?? '' };
}

export async function saveReplySettings(s: ReplySettings, db: ArgesDb = getDb()): Promise<void> {
  await db.settings.put({ key: SETTINGS_KEY, value: { agencyName: s.agencyName.trim().slice(0, 200), agentName: s.agentName.trim().slice(0, 200) } });
}
