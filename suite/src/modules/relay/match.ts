/**
 * Client matching for email (spec §4.1). Only explicit evidence counts:
 *  - an email address on the message that equals a client's email, or the
 *    mailbox itself belonging to the client (Relay mailboxes are often the
 *    student's own account);
 *  - a client ID or a case reference written in the subject or text.
 * Names, countries and fuzzy text never match. The result is a suggestion:
 * nothing is linked until an employee confirms it, and when more than one
 * client fits the employee must choose.
 */

export type MatchReason = 'sender' | 'recipient' | 'mailbox' | 'client-id' | 'case-reference';

export interface MatchMessage {
  accountEmail: string;
  fromEmail: string;
  toEmails: string[];
  subject: string;
  text: string;
}

export interface MatchClient {
  id: string;
  externalId: string;
  email?: string;
  status?: string;
}
export interface MatchCase {
  id: string;
  clientId: string;
  reference?: string;
}

export interface Candidate {
  clientId: string;
  /** Set when a case reference matched; the employee can still change it. */
  caseId: string;
  reasons: MatchReason[];
}

export interface MatchResult {
  state: 'none' | 'single' | 'ambiguous';
  candidates: Candidate[];
}

export const normEmail = (s: string | undefined): string => (s ?? '').trim().toLowerCase();

/** IDs shorter than this are too likely to appear by chance ("A1", "12"). */
const MIN_TOKEN = 4;

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when `token` appears in `hay` as a whole word (case-insensitive). */
export function containsToken(hay: string, token: string): boolean {
  const t = token.trim();
  if (t.length < MIN_TOKEN) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(t)}($|[^\\p{L}\\p{N}])`, 'iu').test(hay);
}

export function matchClients(msg: MatchMessage, clients: MatchClient[], cases: MatchCase[]): MatchResult {
  const found = new Map<string, Candidate>();
  const add = (clientId: string, reason: MatchReason, caseId = '') => {
    const c = found.get(clientId) ?? { clientId, caseId: '', reasons: [] };
    if (!c.reasons.includes(reason)) c.reasons.push(reason);
    if (caseId && !c.caseId) c.caseId = caseId;
    found.set(clientId, c);
  };
  const account = normEmail(msg.accountEmail);
  const from = normEmail(msg.fromEmail);
  const to = new Set(msg.toEmails.map(normEmail).filter(Boolean));
  const hay = `${msg.subject}\n${msg.text}`;

  for (const c of clients) {
    if (c.status === 'archived') continue;
    const email = normEmail(c.email);
    if (email) {
      if (email === from) add(c.id, 'sender');
      if (to.has(email)) add(c.id, 'recipient');
      if (email === account) add(c.id, 'mailbox');
    }
    if (containsToken(hay, c.externalId)) add(c.id, 'client-id');
  }
  const live = new Set(clients.filter((c) => c.status !== 'archived').map((c) => c.id));
  for (const k of cases) {
    if (!live.has(k.clientId) || !k.reference) continue;
    if (containsToken(hay, k.reference)) add(k.clientId, 'case-reference', k.id);
  }

  const candidates = [...found.values()].sort((a, b) => b.reasons.length - a.reasons.length);
  return { state: candidates.length === 0 ? 'none' : candidates.length === 1 ? 'single' : 'ambiguous', candidates };
}

export const REASON_TEXT: Record<MatchReason, string> = {
  sender: 'sender is the client',
  recipient: 'sent to the client',
  mailbox: "client's own mailbox",
  'client-id': 'client ID in the text',
  'case-reference': 'case reference in the text',
};
