import { describe, expect, it } from 'vitest';
import { inboxSummary, normalizeServerUrl, RelayConnector, RelayError } from '../../src/modules/relay/connector';
import { MailItems } from '../../src/modules/relay/mail';
import { gmailLink } from '../../src/modules/relay/gmail';
// @ts-expect-error plain JS fixture shared with the e2e
import { createFakeRelay, fakeFetch } from '../fixtures/fake-relay.mjs';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

const SERVER = 'https://relay.example.com';

async function setup() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  const relay = createFakeRelay();
  const mail = new MailItems(() => env.db, () => env.vault);
  const connector = new RelayConnector(() => env.db, () => env.vault, () => mail, fakeFetch(relay, SERVER));
  return { ...env, relay, mail, connector };
}

describe('Relay connector', () => {
  it('normalises the server address and refuses plain http on the internet', () => {
    expect(normalizeServerUrl('relay.example.com/')).toBe(SERVER);
    expect(normalizeServerUrl('http://127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080');
    expect(() => normalizeServerUrl('http://relay.example.com')).toThrow(RelayError);
    expect(() => normalizeServerUrl('https://u:p@relay.example.com')).toThrow(/password/);
  });

  it('authorization: a wrong password stores nothing; the right one stores a sealed token, never the password', async () => {
    const s = await setup();
    await expect(s.connector.connect(SERVER, 'nope')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    expect(await s.connector.read()).toBeNull();
    const c = await s.connector.connect(SERVER, 'relay-pass');
    expect(c.status).toBe('connected');
    const raw = JSON.stringify(await s.db.settings.toArray());
    expect(raw).not.toContain('relay-pass');
    expect(raw).not.toContain(c.token);
    expect(raw).not.toContain('relay.example.com');
  });

  it('no false counts: the inbox summary is null until connected and synced', async () => {
    const s = await setup();
    expect(await inboxSummary(s.connector, s.mail)).toEqual({ state: 'disconnected', unread: null, lastSyncAt: '' });
    await s.connector.connect(SERVER, 'relay-pass');
    expect((await inboxSummary(s.connector, s.mail)).unread).toBeNull();
    await s.connector.sync();
    // 6 messages; one read and one handled.
    expect((await inboxSummary(s.connector, s.mail)).unread).toBe(4);
  });

  it('pages through the cursor, and a second sync fetches nothing new and duplicates nothing', async () => {
    const s = await setup();
    await s.connector.connect(SERVER, 'relay-pass');
    for (let i = 0; i < 405; i++) s.relay.add({ account: 'student.a@example.com', msg_id: `1900${i.toString(16).padStart(4, '0')}`, ts: Date.now(), from_email: 'x@example.com', subject: `Bulk ${i}` });
    const first = await s.connector.sync();
    expect(first.pages).toBe(2);
    expect(first.added).toBe(411);
    const again = await s.connector.sync();
    expect(again.added + again.updated).toBe(0);
    expect(await s.db.mailLinks.count()).toBe(411);
    // A change on the server comes back as an update, not a new row.
    s.relay.add({ ...s.relay.mail.find((m: { msg_id: string }) => m.msg_id === '18c0a1'), read: true });
    const third = await s.connector.sync();
    expect(third).toMatchObject({ added: 0, updated: 1 });
  });

  it('account isolation: the same message id in two mailboxes is two items, each opening its own account', async () => {
    const s = await setup();
    await s.connector.connect(SERVER, 'relay-pass');
    s.relay.add({ account: 'student.b@example.com', msg_id: '18c0a1', ts: Date.now(), from_email: 'x@example.com', subject: 'Same id, other box' });
    await s.connector.sync();
    const items = (await s.mail.list()).filter((i) => i.messageId === '18c0a1');
    expect(items).toHaveLength(2);
    const a = items.find((i) => i.accountEmail === 'student.a@example.com')!;
    const b = items.find((i) => i.accountEmail === 'student.b@example.com')!;
    expect(a.accountRef).not.toBe(b.accountRef);
    expect(gmailLink(a.accountEmail, a.messageId)).toContain('authuser=student.a%40example.com');
    expect(gmailLink(b.accountEmail, b.messageId)).toContain('authuser=student.b%40example.com');
    expect(gmailLink(a.accountEmail, a.messageId)).not.toMatch(/\/u\/\d/);
    // Mailbox addresses and subjects are not readable in the database.
    const raw = JSON.stringify(await s.db.mailLinks.toArray());
    expect(raw).not.toContain('student.a@example.com');
    expect(raw).not.toContain('Offer letter');
  });

  it('message text is fetched on demand and not stored unless saved', async () => {
    const s = await setup();
    await s.connector.connect(SERVER, 'relay-pass');
    await s.connector.sync();
    const item = (await s.mail.list()).find((i) => i.messageId === '18c0a1')!;
    expect(item.text).toBe('');
    const text = await s.connector.fetchText(item.relayId);
    expect(text).toContain('your offer');
    expect((await s.mail.get(item.id)).text).toBe('');
    await s.mail.saveText(item.id, text);
    expect((await s.mail.get(item.id)).text).toContain('your offer');
  });

  it('a revoked token flips to "sign in again" without showing counts, and reconnecting keeps the cursor', async () => {
    const s = await setup();
    await s.connector.connect(SERVER, 'relay-pass');
    await s.connector.sync();
    s.relay.revokeAll();
    await expect(s.connector.sync()).rejects.toMatchObject({ code: 'SIGNED_OUT' });
    const sum = await inboxSummary(s.connector, s.mail);
    expect(sum).toMatchObject({ state: 'signed-out', unread: null });
    const before = (await s.connector.read())!.cursor;
    expect(before).toBeGreaterThan(0);
    await s.connector.connect(SERVER, 'relay-pass');
    expect((await s.connector.read())!.cursor).toBe(before);
    expect((await s.connector.sync()).added).toBe(0);
  });

  it('disconnect forgets the token and removes unlinked Relay mail; linked mail stays with its client', async () => {
    const s = await setup();
    const client = await s.repos.createClient({ externalId: 'ST-0001', data: { displayName: 'Student A', email: 'student.a@example.com' } });
    await s.connector.connect(SERVER, 'relay-pass');
    await s.connector.sync();
    const keep = (await s.mail.list()).find((i) => i.messageId === '18c0a1')!;
    await s.mail.link(keep.id, client.id);
    const manual = await s.mail.upsert({ accountEmail: 'me@agency.example', messageId: 'abc12345', subject: 'Saved by hand' }, 'gmail');
    const out = await s.connector.disconnect();
    expect(out).toMatchObject({ serverUrl: SERVER, removed: 5 });
    expect(await s.connector.read()).toBeNull();
    const left = await s.mail.list();
    expect(left.map((i) => i.id).sort()).toEqual([keep.id, manual.id].sort());
    expect(await inboxSummary(s.connector, s.mail)).toMatchObject({ state: 'disconnected', unread: null });
    await expect(s.connector.sync()).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('marks handled on the server only from an explicit call', async () => {
    const s = await setup();
    await s.connector.connect(SERVER, 'relay-pass');
    await s.connector.sync();
    const posts = () => s.relay.requests.filter((r: { method: string; path: string }) => r.method === 'POST' && r.path === '/api/mail').length;
    expect(posts()).toBe(0);
    const item = (await s.mail.list()).find((i) => i.messageId === '18c0b1')!;
    await s.connector.markHandled(item.id, true);
    expect(posts()).toBe(1);
    expect((await s.mail.get(item.id)).handled).toBe(true);
  });
});

describe('Standalone mail items', () => {
  it('reimporting the same message does not duplicate, and adds text only when asked', async () => {
    const s = await setup();
    const first = await s.mail.upsert({ accountEmail: 'Office@Agency.example', messageId: '18d00f', subject: 'Hello', text: 'Body here' }, 'gmail');
    expect(first.status).toBe('added');
    expect((await s.mail.get(first.id)).text).toBe('');
    expect((await s.mail.get(first.id)).snippet).toBe('');
    const again = await s.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18D00F', text: 'Body here', saveText: true }, 'gmail');
    expect(again).toEqual({ id: first.id, status: 'updated' });
    expect(await s.db.mailLinks.count()).toBe(1);
    const item = await s.mail.get(first.id);
    expect(item.text).toBe('Body here');
    expect(item.subject).toBe('Hello');
  });

  it('a link is never changed by a reimport, and links refuse a case of another client', async () => {
    const s = await setup();
    const a = await s.repos.createClient({ externalId: 'A-100', data: { displayName: 'A' } });
    const b = await s.repos.createClient({ externalId: 'B-100', data: { displayName: 'B' } });
    const caseB = await s.repos.createCase({ clientId: b.id, data: { institution: 'Uni B', checklist: [] } });
    const m = await s.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18d010' }, 'gmail');
    await expect(s.mail.link(m.id, a.id, caseB.id)).rejects.toMatchObject({ code: 'INTEGRITY' });
    await s.mail.link(m.id, a.id);
    await s.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18d010', subject: 'New subject' }, 'gmail');
    const item = await s.mail.get(m.id);
    expect(item).toMatchObject({ clientId: a.id, linkState: 'linked', subject: 'New subject' });
  });

  it('retention removes old unlinked mail only', async () => {
    const s = await setup();
    const a = await s.repos.createClient({ externalId: 'A-100', data: { displayName: 'A' } });
    const old1 = await s.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18d020' }, 'gmail');
    const old2 = await s.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18d021' }, 'gmail');
    await s.mail.link(old2.id, a.id);
    await s.mail.setRetentionDays(7);
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(await s.mail.applyRetention(later)).toBe(1);
    expect((await s.mail.list()).map((i) => i.id)).toEqual([old2.id]);
    expect(await s.db.mailLinks.get(old1.id)).toBeUndefined();
  });

  it('deleting a client removes its linked mail', async () => {
    const s = await setup();
    const a = await s.repos.createClient({ externalId: 'A-100', data: { displayName: 'A' } });
    const m = await s.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18d030' }, 'gmail');
    await s.mail.link(m.id, a.id);
    await s.repos.deleteClient(a.id);
    expect(await s.db.mailLinks.count()).toBe(0);
  });
});
