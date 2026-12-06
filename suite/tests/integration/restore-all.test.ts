/**
 * Phase 7 restore test: a backup of a vault that uses every module restores
 * into a brand-new vault (another profile, another passphrase), and every
 * module reads its data back. Also: restoring into a vault that already has
 * some of the same email neither fails nor duplicates it.
 */
import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { applyRestore, createBackup, readBackup } from '../../src/backup/backup';
import { Documents } from '../../src/modules/docready/documents';
import { Workspaces } from '../../src/modules/deskflow/workspaces';
import { WatchRules } from '../../src/modules/portalwatch/rules';
import { Sops } from '../../src/modules/processbook/sops';
import { RelayConnector } from '../../src/modules/relay/connector';
import { MailItems } from '../../src/modules/relay/mail';
import { ArgesDb } from '../../src/repositories/db';
import { Repositories } from '../../src/repositories/repos';
import { Vault } from '../../src/security/vault';
import { loadDemoData } from '../../src/fixtures/demo';
import { uuid } from '../../src/lib/encoding';
// @ts-expect-error plain JS fixture shared with the e2e
import { createFakeRelay, fakeFetch } from '../fixtures/fake-relay.mjs';
import { makePdf, makePng } from '../fixtures/files';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

const BACKUP_PASS = 'backup passphrase 2026';

function modules(db: ArgesDb, vault: Vault) {
  const mail = new MailItems(() => db, () => vault);
  return {
    repos: new Repositories(() => db, () => vault),
    docs: new Documents(() => db, () => vault),
    ws: new Workspaces(() => db, () => vault),
    watch: new WatchRules(() => db, () => vault),
    sops: new Sops(() => db, () => vault),
    mail,
    relay: (fetchFn?: unknown) => new RelayConnector(() => db, () => vault, () => mail, fetchFn as never),
  };
}

async function seededEverything() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  const m = modules(env.db, env.vault);
  await loadDemoData(m.repos);
  const [amira] = (await m.repos.listClients()).filter((c) => c.externalId === 'DEMO-0001');
  const { added } = await m.docs.addFiles(amira!.id, [{ name: 'passport.pdf', bytes: await makePdf(1, 'passport') }]);
  await m.ws.create({ clientId: amira!.id, name: 'Northbridge', links: [{ url: 'https://apply.example.edu/portal' }] });
  await m.watch.create({ clientId: amira!.id, url: 'https://apply.example.edu/status', selector: '#s', label: 'Uni status', initialText: 'Under review' });
  const sop = await m.sops.create({ title: 'Submit an application', steps: [] });
  const img = await m.sops.addImage(sop.id, makePng(8, 8) as Uint8Array<ArrayBuffer>);
  await m.sops.save({ ...sop, steps: [{ id: 's1', kind: 'click', title: 'Click Continue', instruction: '', url: '', selectorHint: '', timestamp: '2026-12-06T00:00:00Z', notes: '', imageId: img }] });
  // Email: one saved from Gmail and linked, plus Relay mail.
  const saved = await m.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18e00aa2', subject: 'Your offer', text: 'Kept text', saveText: true }, 'gmail');
  await m.mail.link(saved.id, amira!.id);
  const relay = m.relay(fakeFetch(createFakeRelay(), 'https://relay.example.com'));
  await relay.connect('https://relay.example.com', 'relay-pass');
  await relay.sync();
  return { ...env, m, amira: amira!, docId: added[0]!.id, sopId: sop.id };
}

describe('restore test (Phase 7)', () => {
  it('every module reads its data back after a restore into a new vault', async () => {
    const a = await seededEverything();
    const text = await createBackup(BACKUP_PASS, { db: a.db, vault: a.vault, iterations: TEST_ITERATIONS });
    // The Relay sign-in is a credential for another server: never in a backup.
    const payload = await readBackup(text, BACKUP_PASS);
    expect(payload.stores.settings!.some((r) => r.key === 'relay.connection')).toBe(false);
    const docBytes = await a.m.docs.bytes(a.docId);
    const sopA = await a.m.sops.get(a.sopId);
    const imgBytes = await a.m.sops.imageBytes(sopA.steps[0]!.imageId!);
    const mailA = await a.m.mail.list();

    fakeBrowser.reset();
    const db = new ArgesDb(`restore-${uuid()}`);
    const vault = new Vault(() => db);
    await vault.create('a different vault passphrase', { iterations: TEST_ITERATIONS });
    await applyRestore(payload, 'skip', { db, vault });
    const b = modules(db, vault);

    expect((await b.repos.listClients()).length).toBe(3);
    expect(await b.docs.bytes(a.docId)).toEqual(docBytes);
    expect((await b.ws.list())[0]!.links[0]!.url).toBe('https://apply.example.edu/portal');
    expect((await b.watch.list())[0]!.baselineText).toBe('Under review');
    const sop = await b.sops.get(a.sopId);
    expect(await b.sops.imageBytes(sop.steps[0]!.imageId!)).toEqual(imgBytes);

    // Email: links, saved text and the mailbox directory all survive.
    const mailB = await b.mail.list();
    expect(mailB.length).toBe(mailA.length);
    const offer = mailB.find((i) => i.messageId === '18e00aa2')!;
    expect(offer).toMatchObject({ clientId: a.amira.id, linkState: 'linked', text: 'Kept text', accountEmail: 'office@agency.example' });
    expect((await b.mail.listAccounts()).map((x) => x.email).sort()).toEqual(['office@agency.example', 'student.a@example.com', 'student.b@example.com']);
    // Saving the same email again after the restore updates it instead of adding a copy.
    expect((await b.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18e00aa2' }, 'gmail')).status).toBe('updated');
    // Relay is not connected after a restore; the user signs in again.
    expect(await b.relay().read()).toBeNull();
  });

  it('restoring into a vault that already holds the same emails neither fails nor duplicates', async () => {
    const a = await seededEverything();
    const text = await createBackup(BACKUP_PASS, { db: a.db, vault: a.vault, iterations: TEST_ITERATIONS });

    fakeBrowser.reset();
    const db = new ArgesDb(`restore-${uuid()}`);
    const vault = new Vault(() => db);
    await vault.create('a different vault passphrase', { iterations: TEST_ITERATIONS });
    const b = modules(db, vault);
    // This vault already saved one of the same emails, under its own mailbox reference and id.
    await b.mail.upsert({ accountEmail: 'office@agency.example', messageId: '18e00aa2', subject: 'Saved here first' }, 'gmail');
    await b.mail.upsert({ accountEmail: 'someone@else.example', messageId: '18e00ff0' }, 'gmail');
    const localRef = (await b.mail.listAccounts()).find((x) => x.email === 'office@agency.example')!.ref;

    const r = await applyRestore(await readBackup(text, BACKUP_PASS), 'skip', { db, vault });
    expect(r.skipped).toBeGreaterThan(0);
    const accounts = await b.mail.listAccounts();
    expect(accounts.find((x) => x.email === 'office@agency.example')!.ref).toBe(localRef);
    expect(accounts.map((x) => x.email).sort()).toEqual(['office@agency.example', 'someone@else.example', 'student.a@example.com', 'student.b@example.com']);
    const offers = (await b.mail.list()).filter((i) => i.messageId === '18e00aa2');
    expect(offers).toHaveLength(1);
    expect(offers[0]!.subject).toBe('Saved here first');
    // Every restored email belongs to a mailbox in the directory.
    const refs = new Set(accounts.map((x) => x.ref));
    expect((await b.mail.list()).every((i) => refs.has(i.accountRef))).toBe(true);
  });
});
