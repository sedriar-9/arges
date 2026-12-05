import { describe, expect, it } from 'vitest';
import { loadDemoData, removeDemoData, DEMO_CLIENT_COUNT } from '../../src/fixtures/demo';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

async function unlocked() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  return env;
}

describe('repositories', () => {
  it('stores sensitive fields only inside the sealed box', async () => {
    const { repos, db } = await unlocked();
    const c = await repos.createClient({ externalId: 'X-1', data: { displayName: 'Private Name', email: 'p@example.com' } });
    const raw = await db.clients.get(c.id);
    expect(JSON.stringify(raw)).not.toContain('Private Name');
    expect(Object.keys(raw!).sort()).toEqual(['createdAt', 'externalId', 'id', 'sealed', 'source', 'status', 'updatedAt']);
  });

  it('a sealed box cannot be moved to another row', async () => {
    const { repos, db } = await unlocked();
    const a = await repos.createClient({ externalId: 'A', data: { displayName: 'A person' } });
    const b = await repos.createClient({ externalId: 'B', data: { displayName: 'B person' } });
    const rowA = await db.clients.get(a.id);
    await db.clients.update(b.id, { sealed: rowA!.sealed });
    await expect(repos.getClient(b.id)).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
  });

  it('enforces unique client IDs and case/task ownership', async () => {
    const { repos } = await unlocked();
    const a = await repos.createClient({ externalId: 'A', data: { displayName: 'A person' } });
    const b = await repos.createClient({ externalId: 'B', data: { displayName: 'B person' } });
    await expect(repos.createClient({ externalId: 'A', data: { displayName: 'dup' } })).rejects.toMatchObject({ code: 'INTEGRITY' });
    const caseA = await repos.createCase({ clientId: a.id, data: { institution: 'Uni', checklist: [] } });
    await expect(repos.createTask({ clientId: b.id, caseId: caseA.id, data: { title: 't' } })).rejects.toMatchObject({ code: 'INTEGRITY' });
    await expect(repos.createCase({ clientId: 'missing', data: { institution: 'Uni', checklist: [] } })).rejects.toMatchObject({ code: 'INTEGRITY' });
  });

  it('keeps only the origin of a portal URL as a visible index', async () => {
    const { repos, db } = await unlocked();
    const a = await repos.createClient({ externalId: 'A', data: { displayName: 'A person' } });
    const c = await repos.createCase({ clientId: a.id, data: { institution: 'Uni', portalUrl: 'https://apply.example.edu/app?token=secret', checklist: [] } });
    expect((await db.cases.get(c.id))!.portalOrigin).toBe('https://apply.example.edu');
  });

  it('previews and cascades client deletion in one transaction', async () => {
    const { repos, db } = await unlocked();
    await loadDemoData(repos);
    const [first, second] = await repos.listClients();
    const preview = await repos.previewClientDeletion(first!.id);
    expect(preview.cases).toBeGreaterThan(0);
    expect(preview.tasks).toBeGreaterThan(0);
    const otherCases = await db.cases.where('clientId').equals(second!.id).count();
    await repos.deleteClient(first!.id);
    expect(await db.clients.get(first!.id)).toBeUndefined();
    expect(await db.cases.where('clientId').equals(first!.id).count()).toBe(0);
    expect(await db.tasks.where('clientId').equals(first!.id).count()).toBe(0);
    expect(await db.cases.where('clientId').equals(second!.id).count()).toBe(otherCases);
  });

  it('activity log never contains client data', async () => {
    const { repos, db } = await unlocked();
    await repos.createClient({ externalId: 'SECRET-ID', data: { displayName: 'Secret Person' } });
    const log = JSON.stringify(await db.activity.toArray());
    expect(log).not.toContain('Secret Person');
    expect(log).not.toContain('SECRET-ID');
  });

  it('loads demo data idempotently, counts it, and removes only demo rows', async () => {
    const { repos } = await unlocked();
    await repos.createClient({ externalId: 'REAL-1', data: { displayName: 'Real person' } });
    expect((await loadDemoData(repos)).clients).toBe(DEMO_CLIENT_COUNT);
    expect((await loadDemoData(repos)).clients).toBe(0);
    const counts = await repos.overviewCounts();
    expect(counts.activeClients).toBe(DEMO_CLIENT_COUNT + 1);
    expect(counts.openCases).toBe(4);
    expect(counts.tasksDue).toBe(2); // one due today, one overdue
    expect(await removeDemoData(repos)).toBe(DEMO_CLIENT_COUNT);
    expect((await repos.listClients()).map((c) => c.externalId)).toEqual(['REAL-1']);
  });
});
