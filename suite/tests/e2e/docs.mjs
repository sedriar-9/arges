/**
 * Phase 3 gate in real Chromium, on the release build (ready-to-load):
 * offline passport OCR with the bundled engine and language files, review
 * before saving, cancel, DocReady intake (corrupt file rejected on its own),
 * merge, ZIP export with manifest, and DocMatch with a document value.
 *
 * The passport image is synthetic: the ICAO 9303 specimen "Utopia" passport
 * lines drawn on a canvas. No real person's data is used.
 */
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import JSZip from 'jszip';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, '../../ready-to-load');
const shots = join(here, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arges-e2e-docs-'));
const PASS = 'e2e vault passphrase one';
const MRZ = ['P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', 'L898902C36UTO7408122F1204159ZE184226B<<<<<10'];

function check(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

const ctx = await chromium.launchPersistentContext(profile, {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  viewport: { width: 1440, height: 1000 },
  acceptDownloads: true,
});

try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const base = `chrome-extension://${new URL(sw.url()).host}`;
  const page = await ctx.newPage();
  await page.goto(`${base}/app.html#/overview`);
  await page.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await page.getByLabel('Confirm passphrase').fill(PASS);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create vault' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Add demo data' }).click();
  await page.waitForFunction(() => document.body.innerText.includes('Client added'));

  // Synthetic passport data page: printed text above, MRZ at the foot.
  const dataUrl = await page.evaluate((mrz) => {
    const c = document.createElement('canvas');
    c.width = 1400;
    c.height = 980;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000';
    g.font = '28px sans-serif';
    g.fillText('PASSPORT   UTOPIA (SPECIMEN)', 60, 80);
    g.fillText('Surname: ERIKSSON', 420, 200);
    g.fillText('Given names: ANNA MARIA', 420, 250);
    g.font = '40px "DejaVu Sans Mono", "Liberation Mono", monospace';
    g.fillText(mrz[0], 40, 840);
    g.fillText(mrz[1], 40, 905);
    return c.toDataURL('image/png');
  }, MRZ);
  const passportPng = join(profile, 'utopia-passport.png');
  writeFileSync(passportPng, Buffer.from(dataUrl.split(',')[1], 'base64'));

  // ---------- SmartCopy OCR ----------
  await page.goto(`${base}/app.html#/smartcopy`);
  await page.getByRole('combobox', { name: 'Current client' }).click();
  await page.getByRole('combobox', { name: 'Current client' }).fill('Amira');
  await page.getByRole('option', { name: /Amira Example/ }).click();
  await page.getByRole('heading', { name: 'Read a passport' }).waitFor();

  // Cancel frees the job.
  await page.getByLabel('Passport file').setInputFiles(passportPng);
  await page.getByLabel(/Also keep this scan/).uncheck();
  await page.getByRole('button', { name: 'Read passport' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByText('Reading was cancelled.').waitFor({ timeout: 30_000 });
  check(true, 'a running OCR job can be cancelled');

  await page.getByLabel(/Also keep this scan/).check();
  const started = Date.now();
  await page.getByRole('button', { name: 'Read passport' }).click();
  await page.getByRole('table', { name: 'Values read from the passport' }).waitFor({ timeout: 180_000 });
  console.log(`    (OCR took ${((Date.now() - started) / 1000).toFixed(1)} s, offline, bundled engine)`);
  const val = (field) => page.locator(`tr[data-field="${field}"] input[aria-label$="as read"]`).inputValue();
  check((await val('passportNumber')) === 'L898902C3', 'passport number read from the MRZ');
  check((await val('birthDate')) === '1974-08-12' && (await val('passportExpiry')) === '2012-04-15', 'dates read and converted to YYYY-MM-DD');
  check(await page.locator('tr[data-field="passportNumber"]').getByText('Check digit OK').isVisible(), 'check digits verified');
  check(!(await page.getByRole('checkbox', { name: 'Save Full name' }).isChecked()), 'values needing review are not pre-ticked');
  await page.screenshot({ path: join(shots, '30-ocr-review.png'), fullPage: true });
  await page.getByRole('button', { name: /^Save \d+ fields? to profile$/ }).click();
  await page.getByText(/Saved \d+ fields? to Amira Example's profile/).waitFor();
  check(true, 'reviewed values saved to the profile');

  // ---------- DocReady ----------
  const good = await PDFDocument.create();
  const font = await good.embedFont(StandardFonts.Helvetica);
  good.addPage([400, 500]).drawText('Transcript (synthetic)', { x: 40, y: 250, size: 20, font });
  const goodPdf = join(profile, 'Amira_transcript.pdf');
  writeFileSync(goodPdf, await good.save());
  const badPdf = join(profile, 'certificate.pdf');
  writeFileSync(badPdf, '%PDF-1.7\nnot really a pdf');

  await page.goto(`${base}/app.html#/documents`);
  await page.getByRole('heading', { name: 'DocReady' }).waitFor();
  await page.locator('tr[data-doc="utopia-passport.png"]').waitFor();
  check(true, 'the passport scan was kept as an encrypted document');
  await page.getByLabel('Add documents').setInputFiles([goodPdf, badPdf]);
  await page.getByText(/Not added: certificate\.pdf: The PDF is damaged/).waitFor();
  check(await page.locator('tr[data-doc="Amira_transcript.pdf"]').isVisible(), 'a corrupt file is rejected on its own; the good one is added');
  check(await page.getByText('Incomplete').isVisible(), 'checklist shows incomplete while documents are missing');

  await page.getByRole('checkbox', { name: 'Select utopia-passport.png' }).check();
  await page.getByRole('checkbox', { name: 'Select Amira_transcript.pdf' }).check();
  await page.getByRole('button', { name: 'Merge to PDF' }).click();
  await page.getByText(/Created merged-2-files\.pdf \(2 pages\)/).waitFor();
  check(true, 'image + PDF merged into a new 2-page PDF');

  await page.getByRole('checkbox', { name: 'Select all' }).check();
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export ZIP' }).click();
  const zipPath = join(profile, 'export.zip');
  await (await dl).saveAs(zipPath);
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const names = Object.keys(zip.files).sort();
  check(names.includes('manifest.txt') && names.length === 4, `ZIP holds 3 files + manifest (${names.join(', ')})`);
  const manifest = await zip.file('manifest.txt').async('string');
  check(manifest.includes('DEMO-0001') && manifest.includes('INCOMPLETE') && !manifest.includes('Bruno'), 'manifest lists this client only and the checklist status');
  await page.screenshot({ path: join(shots, '31-docready.png'), fullPage: true });

  // ---------- DocMatch uses the document value ----------
  await page.goto(`${base}/app.html#/docmatch`);
  await page.getByRole('button', { name: 'Check profile and documents' }).click();
  await page.getByLabel('Check summary').waitFor();
  await page.getByLabel('Show issues only').uncheck();
  const pn = page.locator('[data-rule="field:passportNumber"]');
  check((await pn.getByText('Match', { exact: true }).count()) === 1, 'DocMatch: profile passport number matches the verified document value');
  check((await page.locator('[data-rule="field:fullName"]').getByText('Match', { exact: true }).count()) === 0, 'DocMatch: unconfirmed OCR name is not counted as a match');
  await page.screenshot({ path: join(shots, '32-docmatch-documents.png'), fullPage: true });

  console.log('\nPhase 3 E2E passed.');
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
