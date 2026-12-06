// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { containsToken, matchClients } from '../../src/modules/relay/match';
import { gmailLink, parseMailDate, readGmailInPage } from '../../src/modules/relay/gmail';

const clients = [
  { id: 'c1', externalId: 'ST-0001', email: 'ahmed@example.com' },
  { id: 'c2', externalId: 'ST-0002', email: 'bina@example.com' },
  { id: 'c3', externalId: 'ST-0003', email: 'old@example.com', status: 'archived' },
];
const cases = [{ id: 'k1', clientId: 'c2', reference: 'APP-77821' }];
const msg = (p: Partial<Parameters<typeof matchClients>[0]>) => ({ accountEmail: 'office@agency.example', fromEmail: '', toEmails: [], subject: '', text: '', ...p });

describe('client matching', () => {
  it('matches by sender email, case-insensitively', () => {
    const r = matchClients(msg({ fromEmail: 'Ahmed@Example.com' }), clients, cases);
    expect(r).toMatchObject({ state: 'single', candidates: [{ clientId: 'c1', reasons: ['sender'] }] });
  });

  it("matches the client's own mailbox", () => {
    expect(matchClients(msg({ accountEmail: 'bina@example.com' }), clients, cases).candidates[0]).toMatchObject({ clientId: 'c2', reasons: ['mailbox'] });
  });

  it('matches a client ID or case reference as a whole word only', () => {
    expect(matchClients(msg({ subject: 'Re: ST-0002 documents' }), clients, cases).candidates[0]!.clientId).toBe('c2');
    expect(matchClients(msg({ subject: 'ST-00021' }), clients, cases).state).toBe('none');
    const byRef = matchClients(msg({ text: 'Application app-77821 received' }), clients, cases);
    expect(byRef.candidates[0]).toMatchObject({ clientId: 'c2', caseId: 'k1', reasons: ['case-reference'] });
  });

  it('two clients in one email is ambiguous, never a pick', () => {
    const r = matchClients(msg({ subject: 'ST-0001 and ST-0002' }), clients, cases);
    expect(r.state).toBe('ambiguous');
    expect(r.candidates.map((c) => c.clientId).sort()).toEqual(['c1', 'c2']);
  });

  it('ignores names, short ids and archived clients', () => {
    expect(matchClients(msg({ subject: 'Ahmed Rahman' }), clients, cases).state).toBe('none');
    expect(matchClients(msg({ fromEmail: 'old@example.com' }), clients, cases).state).toBe('none');
    expect(containsToken('ref A1 here', 'A1')).toBe(false);
  });
});

describe('Gmail links', () => {
  it('names the account by address and refuses odd ids', () => {
    expect(gmailLink('A@x.com', '18C0A1')).toBe('https://mail.google.com/mail/?authuser=a%40x.com#all/18c0a1');
    expect(gmailLink('a@x.com', '../evil')).toBe('');
  });
  it('parses Gmail date tooltips', () => {
    expect(parseMailDate('2026-12-01T09:00:00Z')).toBe('2026-12-01T09:00:00.000Z');
    expect(parseMailDate('not a date')).toBe('');
  });
});

describe('reading an open Gmail conversation', () => {
  it('refuses other sites', () => {
    expect(readGmailInPage(false)).toMatchObject({ ok: false, code: 'UNSUPPORTED_SITE' });
  });
});
