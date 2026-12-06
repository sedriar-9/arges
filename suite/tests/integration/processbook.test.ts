import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { buildSopZip, readSopFile } from '../../src/modules/processbook/export';
import { Sops } from '../../src/modules/processbook/sops';
import { makePng } from '../fixtures/files';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

async function setup() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  return { ...env, sops: new Sops(() => env.db, () => env.vault) };
}

const step = (title: string, extra = {}) => ({ id: '', kind: 'click' as const, title, instruction: '', url: 'https://apply.example.edu/start', selectorHint: 'button', timestamp: '2026-12-06T00:00:00Z', notes: '', ...extra });

describe('ProcessBook guides', () => {
  it('stores guides and screenshots encrypted; only PNG/JPEG accepted', async () => {
    const { sops, db } = await setup();
    const sop = await sops.create({ title: 'Secret process name', steps: [step('Click Continue')] });
    const img = await sops.addImage(sop.id, makePng(20, 10) as Uint8Array<ArrayBuffer>);
    await sops.save({ ...sop, steps: sop.steps.map((s) => ({ ...s, imageId: img })) });
    const raw = JSON.stringify([await db.sops.toArray(), await db.sopImages.toArray()]);
    expect(raw).not.toContain('Secret process name');
    expect(raw).not.toContain('Click Continue');
    expect(Object.keys((await db.sops.get(sop.id))!).sort()).toEqual(['id', 'sealed', 'updatedAt', 'version']);
    await expect(sops.addImage(sop.id, new TextEncoder().encode('<svg onload=alert(1)>') as Uint8Array<ArrayBuffer>)).rejects.toThrow(/PNG or JPEG/);
  });

  it('removing a screenshot from a step deletes it on save', async () => {
    const { sops, db } = await setup();
    const sop = await sops.create({ title: 'T', steps: [step('a')] });
    const img = await sops.addImage(sop.id, makePng(4, 4) as Uint8Array<ArrayBuffer>);
    const withImg = await sops.save({ ...sop, steps: sop.steps.map((s) => ({ ...s, imageId: img })) });
    expect(await db.sopImages.count()).toBe(1);
    await sops.save({ ...withImg, steps: withImg.steps.map((s) => ({ ...s, imageId: undefined })) });
    expect(await db.sopImages.count()).toBe(0);
  });

  it('export → import round trip keeps steps, order, tags and images', async () => {
    const { sops } = await setup();
    const png = makePng(30, 20);
    const sop = await sops.create({ title: 'Northbridge submission', tags: ['uni', 'demo'], ownerLabel: 'Admissions', description: 'Line 1\nLine 2', steps: [step('Open portal', { kind: 'navigate' }), step('Fill in “Email”', { kind: 'input', notes: 'Use the client email' }), step('Click Submit')] });
    const img = await sops.addImage(sop.id, png as Uint8Array<ArrayBuffer>);
    const saved = await sops.save({ ...sop, steps: sop.steps.map((s, i) => (i === 1 ? { ...s, imageId: img } : s)) });
    const zipBytes = await buildSopZip(saved, (id) => sops.imageBytes(id));

    const zip = await JSZip.loadAsync(zipBytes);
    expect(Object.keys(zip.files).sort()).toEqual(['images/', 'images/step-02.png', 'sop.html', 'sop.json', 'sop.md']);
    expect(await zip.file('images/step-02.png')!.async('uint8array')).toEqual(png);
    expect(await zip.file('sop.html')!.async('string')).toContain('data:image/png;base64,');

    const imp = await readSopFile(zipBytes);
    expect(imp.warnings).toEqual([]);
    const back = await sops.importGuide(imp);
    expect(back.id).not.toBe(saved.id);
    expect({ title: back.title, tags: back.tags, ownerLabel: back.ownerLabel, description: back.description, version: back.version }).toEqual({ title: saved.title, tags: saved.tags, ownerLabel: saved.ownerLabel, description: saved.description, version: saved.version });
    expect(back.steps.map((s) => [s.kind, s.title, s.notes, s.url, !!s.imageId])).toEqual(saved.steps.map((s) => [s.kind, s.title, s.notes, s.url, !!s.imageId]));
    expect(await sops.imageBytes(back.steps[1]!.imageId!)).toEqual(png);
  });

  it('duplicate and new version copy images and leave the original untouched', async () => {
    const { sops, db } = await setup();
    const sop = await sops.create({ title: 'Guide', steps: [step('a')] });
    const img = await sops.addImage(sop.id, makePng(4, 4) as Uint8Array<ArrayBuffer>);
    const saved = await sops.save({ ...sop, steps: sop.steps.map((s) => ({ ...s, imageId: img })) });
    const v2 = await sops.newVersion(saved.id);
    const dup = await sops.duplicate(saved.id);
    expect([v2.title, v2.version, dup.title, dup.version]).toEqual(['Guide', 2, 'Copy of Guide', 1]);
    expect(await db.sopImages.count()).toBe(3);
    await sops.remove(v2.id);
    expect(await db.sopImages.count()).toBe(2);
    expect((await sops.get(saved.id)).steps[0]!.imageId).toBe(img);
  });
});
