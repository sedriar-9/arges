/**
 * ReplyFlow template language (spec §4.9). Deliberately tiny and strict:
 *
 *   {{client.fullName}}                 a variable from the allowlist below
 *   {{#if case.deadline}} … {{/if}}     shown only when that variable has a value
 *
 * Nothing else is recognised: no expressions, filters, helpers, nesting of
 * #if, HTML or JavaScript. Unknown names are parse errors, so a typo is caught
 * when the template is saved rather than when a message goes out.
 *
 * Rendering is a single pass over the parsed template. Values are inserted
 * as plain text and never parsed again, so a client value that contains
 * "{{…}}" or markup cannot inject anything. A variable without a value stays
 * in the draft as its "{{name}}" marker; the draft cannot be copied or
 * inserted while any marker remains (see unresolved()).
 */

export const VARIABLES = [
  { name: 'client.fullName', label: 'Client full name' },
  { name: 'client.givenName', label: 'Client given name' },
  { name: 'client.familyName', label: 'Client family name' },
  { name: 'client.id', label: 'Client ID' },
  { name: 'client.email', label: 'Client email' },
  { name: 'client.phone', label: 'Client phone' },
  { name: 'client.program', label: 'Program' },
  { name: 'client.passportExpiry', label: 'Passport expiry' },
  { name: 'case.institution', label: 'Institution' },
  { name: 'case.title', label: 'Case title' },
  { name: 'case.reference', label: 'Application reference' },
  { name: 'case.deadline', label: 'Case deadline' },
  { name: 'case.status', label: 'Case status' },
  { name: 'case.portalUrl', label: 'Portal address' },
  { name: 'case.missingDocuments', label: 'Missing documents (list)' },
  { name: 'agency.name', label: 'Agency name' },
  { name: 'agent.name', label: 'Your name' },
  { name: 'today', label: 'Today’s date' },
] as const;
export type VariableName = (typeof VARIABLES)[number]['name'];
const ALLOWED = new Set<string>(VARIABLES.map((v) => v.name));

export type Values = Partial<Record<VariableName, string>>;

type Node = { t: 'text'; s: string } | { t: 'var'; name: VariableName } | { t: 'if'; name: VariableName; body: Node[] };

export class TemplateError extends Error {
  constructor(
    message: string,
    public readonly at: number,
  ) {
    super(message);
    this.name = 'TemplateError';
  }
}

const TAG = /\{\{\s*([^{}]*?)\s*\}\}/g;
const NAME = /^[a-zA-Z]+(?:\.[a-zA-Z]+)?$/;

export const MAX_TEMPLATE_LENGTH = 20_000;

export function parse(src: string): Node[] {
  if (src.length > MAX_TEMPLATE_LENGTH) throw new TemplateError(`Templates can be up to ${MAX_TEMPLATE_LENGTH.toLocaleString()} characters.`, 0);
  const root: Node[] = [];
  let cur = root;
  let open: { name: VariableName; at: number } | null = null;
  let last = 0;
  for (const m of src.matchAll(TAG)) {
    const at = m.index!;
    if (at > last) cur.push({ t: 'text', s: src.slice(last, at) });
    last = at + m[0].length;
    const inner = m[1]!;
    if (inner.startsWith('#if ')) {
      const name = inner.slice(4).trim();
      if (open) throw new TemplateError('A {{#if}} block cannot contain another {{#if}}.', at);
      if (!ALLOWED.has(name)) throw new TemplateError(`Unknown variable “${name}” in {{#if}}.`, at);
      const node: Node = { t: 'if', name: name as VariableName, body: [] };
      cur.push(node);
      cur = node.body;
      open = { name: name as VariableName, at };
      continue;
    }
    if (inner === '/if') {
      if (!open) throw new TemplateError('{{/if}} without a matching {{#if}}.', at);
      cur = root;
      open = null;
      continue;
    }
    if (!NAME.test(inner) || !ALLOWED.has(inner)) {
      throw new TemplateError(inner ? `Unknown variable “${inner.slice(0, 60)}”.` : 'Empty {{ }}.', at);
    }
    cur.push({ t: 'var', name: inner as VariableName });
  }
  if (open) throw new TemplateError(`{{#if ${open.name}}} is never closed with {{/if}}.`, open.at);
  // Single braces are fine as text, but a stray "{{" or "}}" means a broken tag.
  const rest = src.slice(last);
  if (rest) cur.push({ t: 'text', s: rest });
  for (const n of flatten(root)) {
    if (n.t === 'text' && (n.s.includes('{{') || n.s.includes('}}'))) throw new TemplateError('A “{{” or “}}” is not part of a complete tag.', src.indexOf(n.s));
  }
  return root;
}

function flatten(nodes: Node[]): Node[] {
  return nodes.flatMap((n) => (n.t === 'if' ? [n, ...flatten(n.body)] : [n]));
}

/** Variables a template uses (in #if conditions and as values), in first-use order. */
export function usedVariables(src: string): VariableName[] {
  const out: VariableName[] = [];
  for (const n of flatten(parse(src))) if ((n.t === 'var' || n.t === 'if') && !out.includes(n.name)) out.push(n.name);
  return out;
}

/** Strips control characters (except newline and tab) from a value. */
function clean(v: string): string {
  // eslint-disable-next-line no-control-regex
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, '');
}

const has = (v: string | undefined) => typeof v === 'string' && v.trim() !== '';

export interface Rendered {
  text: string;
  /** Variables shown (not inside a skipped #if) that had no value. */
  missing: VariableName[];
}

export function render(src: string, values: Values): Rendered {
  const missing: VariableName[] = [];
  const walk = (nodes: Node[]): string =>
    nodes
      .map((n) => {
        if (n.t === 'text') return n.s;
        if (n.t === 'if') return has(values[n.name]) ? walk(n.body) : '';
        const v = values[n.name];
        if (has(v)) return clean(v!);
        if (!missing.includes(n.name)) missing.push(n.name);
        return `{{${n.name}}}`;
      })
      .join('');
  const text = walk(parse(src))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  return { text, missing };
}

/** Markers still in an edited draft. Copy and insert stay blocked until this is empty. */
export function unresolved(draft: string): string[] {
  return Array.from(new Set(Array.from(draft.matchAll(/\{\{[^{}]*\}\}/g), (m) => m[0])));
}

export function variableLabel(name: string): string {
  return VARIABLES.find((v) => v.name === name)?.label ?? name;
}
