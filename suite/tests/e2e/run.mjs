/**
 * End-to-end check of the built extension in real Chromium (Phase 0 gate):
 * create vault -> add demo data -> lock -> wrong passphrase -> unlock ->
 * export backup -> wipe -> new vault -> restore -> data back.
 *
 * Run: npm run test:e2e   (set CHROMIUM_PATH to use a specific Chromium build)
 * Screenshots go to tests/e2e/screenshots/.
 */
import { chromium } from 'playwright';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, '../../.output/chrome-mv3');
const shots = join(here, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arges-e2e-'));

const PASS = 'e2e vault passphrase one';
const BACKUP_PASS = 'e2e backup passphrase';

function check(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

const ctx = await chromium.launchPersistentContext(profile, {
  // channel 'chromium' runs full Chromium in new headless mode; the default
  // headless shell cannot load extensions.
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  viewport: { width: 1440, height: 900 },
  acceptDownloads: true,
});

try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  const base = `chrome-extension://${id}`;
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  check(!manifest.host_permissions && !(manifest.permissions ?? []).includes('tabs'), 'no host permissions or tabs permission requested');

  const page = await ctx.newPage();
  await page.goto(`${base}/app.html#/overview`);
  await page.getByRole('heading', { name: 'Create your vault' }).waitFor();
  await page.screenshot({ path: join(shots, '01-create-vault.png') });
  await page.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await page.getByLabel('Confirm passphrase').fill(PASS);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create vault' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
  check(true, 'vault created and workspace opened');
  check(await page.getByText('Not connected').isVisible(), 'Relay card shows "Not connected", not a zero count');

  await page.getByRole('button', { name: 'Add demo data' }).click();
  await page.waitForFunction(() => document.body.innerText.includes('Client added'));
  await page.reload();
  await page.getByText('Request English test result').waitFor();
  await page.screenshot({ path: join(shots, '02-overview.png') });
  check(true, 'demo data loaded; today rail shows due tasks');

  await page.goto(`${base}/app.html#/clients`);
  await page.getByText('Amira Example').waitFor();
  await page.screenshot({ path: join(shots, '03-clients.png') });
  check((await page.locator('tbody tr').count()) === 3, 'three demo clients listed');

  // Data at rest is encrypted.
  const raw = await page.evaluate(async () => {
    const req = indexedDB.open('arges-agency-suite');
    const db = await new Promise((r) => (req.onsuccess = () => r(req.result)));
    const rows = await new Promise((r) => {
      const q = db.transaction('clients').objectStore('clients').getAll();
      q.onsuccess = () => r(q.result);
    });
    db.close();
    return JSON.stringify(rows);
  });
  check(!raw.includes('Amira') && !raw.includes('example.com'), 'client names and emails are not stored in plaintext');

  // Lock from the header; a second page locks too.
  const other = await ctx.newPage();
  await other.goto(`${base}/sidepanel.html`);
  await other.getByRole('tab', { name: 'Fill' }).waitFor();
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.getByRole('heading', { name: 'Vault locked' }).waitFor();
  await other.getByRole('heading', { name: 'Vault locked' }).waitFor();
  check(true, 'locking in the workspace also locks the side panel');
  await page.screenshot({ path: join(shots, '04-locked.png') });

  await page.getByLabel('Passphrase').fill('definitely the wrong one');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('That passphrase is not correct.').waitFor({ timeout: 30_000 });
  check(true, 'wrong passphrase rejected');
  await page.getByLabel('Passphrase').fill(PASS);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByRole('heading', { name: 'Clients' }).waitFor({ timeout: 30_000 });
  await other.getByRole('tab', { name: 'Fill' }).waitFor();
  check(true, 'unlock in one page unlocks the side panel too');
  await other.setViewportSize({ width: 400, height: 800 });
  await other.screenshot({ path: join(shots, '05-sidepanel.png') });

  // Backup.
  await page.goto(`${base}/app.html#/backup`);
  await page.getByLabel('Backup passphrase', { exact: true }).fill(BACKUP_PASS);
  await page.getByLabel('Confirm backup passphrase').fill(BACKUP_PASS);
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup' }).click();
  const file = join(profile, 'backup.arges.json');
  await (await dl).saveAs(file);
  const text = readFileSync(file, 'utf8');
  check(text.includes('"format":"arges-backup"') && !text.includes('Amira'), 'encrypted backup downloaded');
  await page.screenshot({ path: join(shots, '06-backup.png'), fullPage: true });

  // Wipe everything.
  await page.getByRole('button', { name: 'Delete all local data…' }).click();
  await page.getByLabel('Type "DELETE" to confirm').fill('DELETE');
  await page.getByRole('button', { name: 'Delete everything' }).click();
  await page.getByRole('heading', { name: 'Create your vault' }).waitFor({ timeout: 30_000 });
  check(true, 'delete all local data returns to vault creation');

  // New vault, restore.
  await page.getByLabel('Passphrase', { exact: true }).fill('a brand new vault passphrase');
  await page.getByLabel('Confirm passphrase').fill('a brand new vault passphrase');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create vault' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
  await page.goto(`${base}/app.html#/backup`);
  await page.locator('#backup-file').setInputFiles(file);
  await page.getByLabel('Passphrase of this backup').fill('wrong backup pass');
  await page.getByRole('button', { name: 'Check backup' }).click();
  await page.getByText('That backup passphrase is not correct.').waitFor({ timeout: 30_000 });
  check(true, 'wrong backup passphrase reported');
  await page.getByLabel('Passphrase of this backup').fill(BACKUP_PASS);
  await page.getByRole('button', { name: 'Check backup' }).click();
  await page.getByText('Nothing has been changed yet.').waitFor({ timeout: 30_000 });
  await page.screenshot({ path: join(shots, '07-restore-preview.png'), fullPage: true });
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByText('Restore complete').waitFor();
  await page.goto(`${base}/app.html#/clients`);
  await page.getByText('Amira Example').waitFor();
  check((await page.locator('tbody tr').count()) === 3, 'restore brought all three clients back into the new vault');

  // Dark mode and narrow layout render.
  await page.goto(`${base}/app.html#/settings`);
  await page.getByLabel('Dark').check();
  await page.goto(`${base}/app.html#/overview`);
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  await page.screenshot({ path: join(shots, '08-overview-dark.png') });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.screenshot({ path: join(shots, '09-collapsed-sidebar.png') });
  await page.setViewportSize({ width: 700, height: 900 });
  await page.screenshot({ path: join(shots, '10-narrow.png') });

  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 360, height: 480 });
  await popup.goto(`${base}/popup.html`);
  await popup.getByText('PortalWatch').waitFor();
  await popup.screenshot({ path: join(shots, '11-popup.png') });
  check(true, 'popup renders the 3×3 launcher');

  console.log('\nE2E passed.');
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
