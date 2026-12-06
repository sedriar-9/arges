import { describe, expect, it } from 'vitest';
import { Workspaces } from '../../src/modules/deskflow/workspaces';
import { ReplyTemplates, DEFAULT_TEMPLATES, HISTORY_LIMIT } from '../../src/modules/replyflow/templates';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

async function setup() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  const ws = new Workspaces(() => env.db, () => env.vault);
  const a = await env.repos.createClient({ externalId: 'A-1', data: { displayName: 'Anna Example' } });
  const b = await env.repos.createClient({ externalId: 'B-1', data: { displayName: 'Ben Sample' } });
  const ka = await env.repos.createCase({ clientId: a.id, data: { institution: 'University A', checklist: [] } });
  return { ...env, ws, a, b, ka };
}

describe('DeskFlow workspaces', () => {
  it('stores links sealed, with tokens stripped unless the user kept them', async () => {
    const { ws, db, a, ka } = await setup();
    const w = await ws.create({
      clientId: a.id,
      caseId: ka.id,
      name: 'Uni A',
      links: [
        { url: 'https://apply.example.edu/app?id=7&token=SECRET-TOKEN', title: 'Application', category: 'portal' },
        { url: 'https://mail.example.com/?sid=SECRET-SID', keepSensitive: true },
      ],
    });
    expect(w.links.map((l) => l.url)).toEqual(['https://apply.example.edu/app?id=7', 'https://mail.example.com/?sid=SECRET-SID']);
    expect(w.links[1]!.keepsSensitive).toBe(true);
    const raw = JSON.stringify(await db.workspaces.toArray());
    expect(raw).not.toContain('SECRET-TOKEN');
    expect(raw).not.toContain('apply.example.edu');
    expect(raw).not.toContain('Uni A');
    expect(Object.keys((await db.workspaces.get(w.id))!).sort()).toEqual(['archived', 'caseId', 'clientId', 'id', 'sealed', 'updatedAt']);
  });

  it('rejects non-web links, skips duplicates, keeps order and edits', async () => {
    const { ws, a } = await setup();
    const w = await ws.create({ clientId: a.id, name: 'W', links: [{ url: 'https://a.example/' }] });
    const r = await ws.addLinks(w.id, [{ url: 'javascript:alert(1)' }, { url: 'https://a.example/' }, { url: 'https://b.example/?code=x' }, { url: 'https://c.example/' }]);
    expect(r).toMatchObject({ added: 2, skipped: 1, invalid: ['javascript:alert(1)'] });
    expect(r.workspace.links.map((l) => l.url)).toEqual(['https://a.example/', 'https://b.example/', 'https://c.example/']);
    const c = r.workspace.links[2]!;
    const moved = await ws.moveLink(w.id, c.id, -1);
    expect(moved.links.map((l) => l.url)).toEqual(['https://a.example/', 'https://c.example/', 'https://b.example/']);
    const renamed = await ws.setLink(w.id, c.id, { title: 'Course page', category: 'institution' });
    expect(renamed.links[1]).toMatchObject({ title: 'Course page', category: 'institution' });
    const removed = await ws.removeLink(w.id, c.id);
    expect(removed.links).toHaveLength(2);
  });

  it('archiving hides the workspace but never touches the client', async () => {
    const { ws, repos, a } = await setup();
    const w = await ws.create({ clientId: a.id, name: 'W' });
    await ws.setArchived(w.id, true);
    expect(await ws.list({ clientId: a.id })).toEqual([]);
    expect((await ws.list({ clientId: a.id, includeArchived: true }))[0]!.archived).toBe(true);
    expect((await repos.getClient(a.id)).externalId).toBe('A-1');
    expect(await repos.listCases(a.id)).toHaveLength(1);
  });

  it('refuses a case from another client, and deleting the client removes its workspaces', async () => {
    const { ws, repos, a, b, ka, db } = await setup();
    await expect(ws.create({ clientId: b.id, caseId: ka.id, name: 'W' })).rejects.toThrow(/does not belong/);
    await ws.create({ clientId: a.id, name: 'Mine' });
    await ws.create({ clientId: b.id, name: 'Theirs' });
    await repos.deleteClient(a.id);
    const left = await db.workspaces.toArray();
    expect(left.map((r) => r.clientId)).toEqual([b.id]);
  });
});

describe('ReplyFlow templates', () => {
  it('seeds the six built-in templates once', async () => {
    const { db } = await setup();
    const t = new ReplyTemplates(() => db);
    const [one, two] = await Promise.all([t.list(), t.list()]);
    expect(one).toHaveLength(DEFAULT_TEMPLATES.length);
    expect(two).toHaveLength(DEFAULT_TEMPLATES.length);
    expect(await db.replyTemplates.count()).toBe(DEFAULT_TEMPLATES.length);
    expect(new Set(one.map((x) => x.category)).size).toBe(6);
  });

  it('versions every save, keeps a bounded history and restores old versions as new ones', async () => {
    const { db } = await setup();
    const t = new ReplyTemplates(() => db);
    let cur = await t.save({ title: 'Chase', category: 'follow_up', subject: 'Hi', body: 'v1 {{client.givenName}}' });
    expect(cur.version).toBe(1);
    expect((await t.save({ ...cur })).version).toBe(1); // unchanged save is not a new version
    for (let i = 2; i <= HISTORY_LIMIT + 3; i++) cur = await t.save({ ...cur, body: `v${i}` });
    expect(cur.version).toBe(HISTORY_LIMIT + 3);
    expect(cur.history).toHaveLength(HISTORY_LIMIT);
    expect(cur.history[0]!.version).toBe(HISTORY_LIMIT + 2);
    const back = await t.restoreVersion(cur.id, HISTORY_LIMIT + 1);
    expect(back).toMatchObject({ version: HISTORY_LIMIT + 4, body: `v${HISTORY_LIMIT + 1}` });
  });

  it('refuses to save a template with an unknown variable', async () => {
    const { db } = await setup();
    const t = new ReplyTemplates(() => db);
    await expect(t.save({ title: 'Bad', category: 'payment', subject: '', body: 'Pay {{client.bankPassword}}' })).rejects.toThrow(/Unknown variable/);
    expect(await db.replyTemplates.count()).toBe(0);
  });
});
