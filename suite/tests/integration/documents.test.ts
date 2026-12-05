import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATE } from '../../src/modules/docready/checklist';
import { Documents } from '../../src/modules/docready/documents';
import { buildZip, exportNames, manifestText } from '../../src/modules/docready/export';
import { mergeToPdf } from '../../src/modules/docready/pdfops';
import { Checks } from '../../src/modules/docmatch/checks';
import { DEFAULT_SETTINGS, runChecks } from '../../src/modules/docmatch/rules';
import { Extracted, mergeIntoProfile } from '../../src/modules/ocr/extracted';
import { toExtraction } from '../../src/modules/ocr/passport';
import { parseMRZ } from '../../src/modules/ocr/engine/mrz';
import { MRZ_SPECIMEN, makePdf, makePng } from '../fixtures/files';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

async function setup() {
  const env = freshEnv();
  await env.vault.create(PASS, { iterations: TEST_ITERATIONS });
  const docs = new Documents(() => env.db, () => env.vault);
  const a = await env.repos.createClient({ externalId: 'A-1', data: { displayName: 'Anna Eriksson', familyName: 'ERIKSSON', givenName: 'ANNA MARIA', birthDate: '1974-08-12' } });
  const b = await env.repos.createClient({ externalId: 'B-1', data: { displayName: 'Ben Sample' } });
  return { ...env, docs, a, b };
}

describe('DocReady documents', () => {
  it('adds good files, rejects a corrupt one independently, skips duplicates and stores nothing readable', async () => {
    const { docs, db, a } = await setup();
    const pdf = await makePdf(2);
    const r = await docs.addFiles(a.id, [
      { name: 'anna_passport.pdf', bytes: pdf },
      { name: 'broken.pdf', bytes: new TextEncoder().encode('%PDF-1.4 garbage') },
      { name: 'photo.png', bytes: makePng(40, 50) },
      { name: 'again.pdf', bytes: pdf },
    ]);
    expect(r.added.map((d) => [d.meta.name, d.category, d.meta.pages])).toEqual([
      ['anna_passport.pdf', 'passport', 2],
      ['photo.png', 'photo', 1],
    ]);
    expect(r.rejected).toEqual([{ name: 'broken.pdf', message: expect.stringMatching(/damaged/) }]);
    expect(r.duplicates).toEqual(['again.pdf']);
    const raw = JSON.stringify([await db.documents.toArray(), await db.documentBlobs.toArray()]);
    expect(raw).not.toContain('anna_passport');
    expect(raw).not.toContain('Page 1');
    expect(await docs.bytes(r.added[0]!.id)).toEqual(pdf);
  });

  it('makes new documents for operations and never changes the source', async () => {
    const { docs, a } = await setup();
    const { added } = await docs.addFiles(a.id, [{ name: 'transcript.pdf', bytes: await makePdf(1) }, { name: 'cert.pdf', bytes: await makePdf(2) }]);
    const before = await docs.bytes(added[0]!.id);
    const merged = await mergeToPdf(await Promise.all(added.map(async (d) => ({ kind: d.meta.kind, bytes: await docs.bytes(d.id) }))));
    const out = await docs.addDerived(a.id, added, merged, { name: 'merged.pdf', operation: 'merge' });
    expect(out.meta).toMatchObject({ pages: 3, derivedFrom: added.map((d) => d.id), operation: 'merge' });
    expect(await docs.bytes(added[0]!.id)).toEqual(before);
    expect(await docs.list(a.id)).toHaveLength(3);
  });

  it('exports only the selected client files, with unique names and a manifest', async () => {
    const { docs, a, b } = await setup();
    const { added } = await docs.addFiles(a.id, [{ name: 'p1.pdf', bytes: await makePdf(1, 'x') }, { name: 'p2.pdf', bytes: await makePdf(1, 'y') }]);
    await docs.addFiles(b.id, [{ name: 'ben.pdf', bytes: await makePdf(1, 'ben') }]);
    for (const d of added) await docs.update(d.id, { category: 'passport' });
    const list = await docs.list(a.id);
    const entries = exportNames(list, DEFAULT_TEMPLATE, { clientId: 'A-1' });
    expect(entries.map((e) => e.fileName)).toEqual(['A-1_Passport.pdf', 'A-1_Passport_2.pdf']);
    const manifest = manifestText(entries, list, DEFAULT_TEMPLATE, { clientId: 'A-1', name: 'Anna Eriksson' });
    expect(manifest).toMatch(/INCOMPLETE/);
    expect(manifest).toMatch(/\[ \] Transcript \(missing\)/);
    const zip = await JSZip.loadAsync(await (await buildZip(entries, (id) => docs.bytes(id), manifest)).arrayBuffer());
    expect(Object.keys(zip.files).sort()).toEqual(['A-1_Passport.pdf', 'A-1_Passport_2.pdf', 'manifest.txt']);
    expect(manifest).not.toContain('ben');
  });

  it('deleting a client removes its documents and their contents', async () => {
    const { docs, db, repos, a } = await setup();
    await docs.addFiles(a.id, [{ name: 'x.pdf', bytes: await makePdf(1) }]);
    expect(await repos.previewClientDeletion(a.id)).toMatchObject({ documents: 1, documentBlobs: 1 });
    await repos.deleteClient(a.id);
    expect(await db.documents.count()).toBe(0);
    expect(await db.documentBlobs.count()).toBe(0);
  });
});

describe('OCR results, profile and DocMatch', () => {
  it('saves reviewed values with originals kept, and DocMatch never passes unverified OCR', async () => {
    const env = await setup();
    const ex = new Extracted(() => env.db, () => env.vault, () => env.repos);
    const { added } = await env.docs.addFiles(env.a.id, [{ name: 'passport.pdf', bytes: await makePdf(1) }]);
    const values = toExtraction(parseMRZ(MRZ_SPECIMEN.join('\n')));
    await ex.record(env.a.id, added[0]!.id, 'passport.pdf', values);

    const chosen = values.filter((v) => ['passportNumber', 'birthDate', 'passportExpiry'].includes(v.target));
    const merged = mergeIntoProfile(env.a.data, [...chosen, { ...values.find((v) => v.target === 'custom:sex')! }]);
    expect(merged).toMatchObject({ passportNumber: 'L898902C3', passportExpiry: '2012-04-15', originals: { birthDate: '12/08/1974', passportExpiry: '15/04/2012' } });
    expect(merged.custom).toEqual([{ key: 'sex', label: 'Sex', type: 'text', value: 'Female' }]);

    const updated = await ex.applyToProfile(env.a, chosen, added[0]!.id);
    expect(updated.data.passportNumber).toBe('L898902C3');

    const { documentObservations } = await import('../../src/modules/docmatch/checks');
    // documentObservations uses the shared singletons, which freshEnv set.
    const docsObs = await documentObservations(env.a.id);
    const results = runChecks({ data: updated.data, externalId: 'A-1', form: null, documents: docsObs, settings: DEFAULT_SETTINGS, today: '2026-12-05' });
    const by = (id: string) => results.find((r) => r.id === id)!;
    expect(by('field:passportNumber')).toMatchObject({ status: 'match', document: 'L898902C3' });
    // Nationality was not accepted (needs review): equal values still are not a pass.
    expect(by('field:nationality')).toMatchObject({ status: 'missing' });
    // Full name in the document needs review; the profile has none → missing, never match.
    expect(by('field:fullName').status).not.toBe('match');

    const conflicting = runChecks({ data: { ...updated.data, birthDate: '1974-08-13' }, externalId: 'A-1', form: null, documents: docsObs, settings: DEFAULT_SETTINGS, today: '2026-12-05' });
    expect(conflicting.find((r) => r.id === 'field:birthDate')).toMatchObject({ status: 'mismatch', document: '1974-08-12' });

    const untrusted = runChecks({ data: { ...updated.data, nationality: 'UTO' }, externalId: 'A-1', form: null, documents: docsObs, settings: DEFAULT_SETTINGS, today: '2026-12-05' });
    expect(untrusted.find((r) => r.id === 'field:nationality')!.status).toBe('uncertain');
    expect(new Checks(() => env.db, () => env.vault)).toBeTruthy();
  });
});
