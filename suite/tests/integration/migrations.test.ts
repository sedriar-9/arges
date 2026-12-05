import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { ArgesDb } from '../../src/repositories/db';
import { ALL_STORES, CURRENT_SCHEMA_VERSION, MIGRATIONS } from '../../src/repositories/schema';
import { uuid } from '../../src/lib/encoding';

describe('IndexedDB migrations (Phase 0 exit gate)', () => {
  it('versions are strictly increasing and the current version is the last', () => {
    const versions = MIGRATIONS.map((m) => m.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
    expect(CURRENT_SCHEMA_VERSION).toBe(versions.at(-1));
  });

  it('a fresh database opens at the current version with every store from the spec', async () => {
    const db = new ArgesDb(`m-${uuid()}`);
    await db.open();
    expect(db.verno).toBe(CURRENT_SCHEMA_VERSION);
    const names = db.tables.map((t) => t.name).sort();
    expect(names).toEqual([...ALL_STORES].sort());
    for (const s of ['clients', 'cases', 'documents', 'extractedFields', 'imports', 'fieldTemplates', 'checks', 'workspaces', 'watchRules', 'watchEvents', 'replyTemplates', 'sops', 'mailLinks', 'tasks', 'activity', 'settings']) {
      expect(names).toContain(s);
    }
    db.close();
  });

  it('upgrades a v1 database to the current version, keeping rows and backfilling task status', async () => {
    const name = `m-${uuid()}`;
    const v1 = new ArgesDb(name, MIGRATIONS.filter((m) => m.version === 1));
    await v1.open();
    expect(v1.verno).toBe(1);
    const clientId = uuid();
    await v1.clients.add({ id: clientId, externalId: 'OLD-1', status: 'active', createdAt: 'x', updatedAt: 'x' });
    await v1.table('tasks').bulkAdd([
      { id: uuid(), clientId, caseId: '', dueAt: '' },
      { id: uuid(), clientId, caseId: '', dueAt: '', status: 'done' },
    ]);
    v1.close();

    const current = new ArgesDb(name);
    await current.open();
    expect(current.verno).toBe(CURRENT_SCHEMA_VERSION);
    expect(await current.clients.get(clientId)).toMatchObject({ externalId: 'OLD-1' });
    const statuses = (await current.tasks.toArray()).map((t) => t.status).sort();
    expect(statuses).toEqual(['done', 'open']);
    // New compound index from v2 is usable.
    expect(await current.tasks.where('[clientId+status]').equals([clientId, 'open']).count()).toBe(1);
    // New store from v2 exists.
    await current.jobs.add({ id: 'j1', kind: 'ocr', state: 'queued', progress: 0, updatedAt: 'x' });
    expect(await current.jobs.count()).toBe(1);
    current.close();
  });

  it('a failing upgrade rolls back and leaves the old version intact', async () => {
    const name = `m-${uuid()}`;
    const v1 = new ArgesDb(name, MIGRATIONS.filter((m) => m.version === 1));
    await v1.open();
    await v1.table('tasks').add({ id: 't1', clientId: '', caseId: '', dueAt: '' });
    v1.close();

    const broken = new ArgesDb(name, [
      ...MIGRATIONS.filter((m) => m.version === 1),
      { version: 2, description: 'broken', stores: { jobs: 'id' }, upgrade: () => { throw new Error('boom'); } },
    ]);
    await expect(broken.open()).rejects.toThrow();
    broken.close();

    const again = new Dexie(name);
    await again.open();
    expect(again.verno).toBe(1);
    expect(again.tables.map((t) => t.name)).not.toContain('jobs');
    again.close();
  });

  it('refuses to open a database created by a newer version instead of corrupting it', async () => {
    const name = `m-${uuid()}`;
    const future = new ArgesDb(name, [...MIGRATIONS, { version: CURRENT_SCHEMA_VERSION + 1, description: 'future', stores: { extra: 'id' } }]);
    await future.open();
    future.close();
    const current = new ArgesDb(name);
    await expect(current.open()).rejects.toThrow(/newer version/);
  });
});
