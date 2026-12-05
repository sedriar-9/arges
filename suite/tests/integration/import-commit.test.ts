import { describe, expect, it } from 'vitest';
import { csvToTable } from '../../src/modules/sheetflow/csv';
import { buildPlan } from '../../src/modules/sheetflow/plan';
import { commitImport, listImports } from '../../src/modules/sheetflow/commit';
import type { ColumnMapping } from '../../src/modules/sheetflow/mapping';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

const M: ColumnMapping = [{ kind: 'externalId' }, { kind: 'field', key: 'fullName' }, { kind: 'field', key: 'phone' }];

async function setup() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  return env;
}

describe('import commit (Phase 1 exit gate)', () => {
  it('creates clients, preserving leading zeros through encryption', async () => {
    const env = await setup();
    const p = buildPlan({ table: csvToTable('id,name,phone\n00123,Ahmed Rahman,01712000000\n00124,Zoë Ünal,'), headerRow: 0, mapping: M, dateOrders: {}, generateIds: false, existing: [] });
    const r = await commitImport(p, 'students.csv', { db: env.db, vault: env.vault });
    expect(r).toMatchObject({ created: 2, merged: 0, skipped: 0 });
    const clients = await env.repos.listClients();
    expect(clients.map((c) => c.externalId).sort()).toEqual(['00123', '00124']);
    expect(clients.find((c) => c.externalId === '00123')!.data.phone).toBe('01712000000');
    expect(clients.find((c) => c.externalId === '00124')!.data.displayName).toBe('Zoë Ünal');
    const imports = await listImports({ db: env.db, vault: env.vault });
    expect(imports[0]).toMatchObject({ sourceName: 'students.csv', counts: { created: 2 } });
    expect(JSON.stringify(await env.db.imports.toArray())).not.toContain('students.csv');
  });

  it('merges into an existing client when chosen', async () => {
    const env = await setup();
    const c = await env.repos.createClient({ externalId: 'ST-1', data: { displayName: 'Old Name', email: 'keep@example.com' } });
    const p = buildPlan({ table: csvToTable('id,name,phone\nST-1,New Name,0999'), headerRow: 0, mapping: M, dateOrders: {}, generateIds: false, existing: await env.repos.listClients() });
    expect(p.rows[0]!.changes.map((x) => x.key)).toEqual(['fullName', 'phone']);
    p.rows[0]!.action = 'merge';
    await commitImport(p, 'f.csv', { db: env.db, vault: env.vault });
    const after = await env.repos.getClient(c.id);
    expect(after.data).toMatchObject({ displayName: 'New Name', phone: '0999', email: 'keep@example.com' });
  });

  it('rolls back everything if an ID was taken after the preview', async () => {
    const env = await setup();
    const p = buildPlan({ table: csvToTable('id,name,phone\nA1,One,\nA2,Two,'), headerRow: 0, mapping: M, dateOrders: {}, generateIds: false, existing: [] });
    await env.repos.createClient({ externalId: 'A2', data: { displayName: 'Sneaked in' } });
    await expect(commitImport(p, 'f.csv', { db: env.db, vault: env.vault })).rejects.toThrow(/already in use/);
    expect((await env.repos.listClients()).map((c) => c.externalId)).toEqual(['A2']);
    expect(await env.db.imports.count()).toBe(0);
  });

  it('rolls back if a merge target changed after the preview', async () => {
    const env = await setup();
    const c = await env.repos.createClient({ externalId: 'ST-1', data: { displayName: 'Old' } });
    const p = buildPlan({ table: csvToTable('id,name,phone\nST-1,New,\nB1,Other,'), headerRow: 0, mapping: M, dateOrders: {}, generateIds: false, existing: await env.repos.listClients() });
    p.rows[0]!.action = 'merge';
    await new Promise((r) => setTimeout(r, 5));
    await env.repos.updateClient(c.id, { data: { notes: 'edited meanwhile' } });
    await expect(commitImport(p, 'f.csv', { db: env.db, vault: env.vault })).rejects.toThrow(/changed after the preview/);
    expect(await env.db.clients.count()).toBe(1);
    expect((await env.repos.getClient(c.id)).data.displayName).toBe('Old');
  });

  it('refuses to create a row whose plan does not allow it', async () => {
    const env = await setup();
    const p = buildPlan({ table: csvToTable('id,name,phone\nA1,,'), headerRow: 0, mapping: M, dateOrders: {}, generateIds: false, existing: [] });
    p.rows[0]!.action = 'new';
    await expect(commitImport(p, 'f.csv', { db: env.db, vault: env.vault })).rejects.toThrow(/cannot be created/);
    expect(await env.db.clients.count()).toBe(0);
  });
});
