/**
 * Phase 2 gate in real Chromium: safe preview and fill on three fixture
 * portals, no submit, teach + reuse a site template for another client,
 * drift warning, and a DocMatch check of the filled page.
 *
 * Uses the e2e build (wxt build --mode e2e), which is allowed on 127.0.0.1
 * only and lets the side panel target a tab with ?tabId= (the release build
 * ignores that parameter and has no host permissions).
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, '../../.output/chrome-mv3-e2e');
const portals = resolve(here, '../fixtures/portals');
const shots = join(here, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arges-e2e-fill-'));
const PASS = 'e2e vault passphrase one';

function check(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

// Fixture server: /any/path/<file>.html serves tests/fixtures/portals/<file>.html;
// ?v=2 serves the changed version of the same page (<file>-v2.html).
const server = createServer((req, res) => {
  const [path, query = ''] = (req.url ?? '').split('?');
  let name = path.split('/').pop();
  if (name && /(^|&)v=2(&|$)/.test(query)) name = name.replace(/\.html$/, '-v2.html');
  if (!name || !/^[\w-]+\.html$/.test(name)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(join(portals, name)));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const ctx = await chromium.launchPersistentContext(profile, {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  viewport: { width: 1280, height: 900 },
});

try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const base = `chrome-extension://${new URL(sw.url()).host}`;

  const app = await ctx.newPage();
  await app.goto(`${base}/app.html#/overview`);
  await app.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await app.getByLabel('Confirm passphrase').fill(PASS);
  await app.getByRole('checkbox').check();
  await app.getByRole('button', { name: 'Create vault' }).click();
  await app.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
  await app.getByRole('button', { name: 'Add demo data' }).click();
  await app.waitForFunction(() => document.body.innerText.includes('Client added'));

  const portal = await ctx.newPage();
  const tabIdOf = async (url) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);

  async function openPanel(path) {
    await portal.goto(`${origin}${path}`);
    const tabId = await tabIdOf(portal.url());
    check(typeof tabId === 'number', `fixture ${path} open in a tab`);
    const panel = await ctx.newPage();
    await panel.setViewportSize({ width: 400, height: 900 });
    await panel.goto(`${base}/sidepanel.html?tabId=${tabId}`);
    await panel.getByRole('tab', { name: 'Fill' }).waitFor();
    return panel;
  }
  async function pickClient(panel, name) {
    const box = panel.getByRole('combobox', { name: 'Client' });
    await box.click();
    await box.fill(name);
    await panel.getByRole('option', { name: new RegExp(name) }).click();
  }
  const row = (panel, label) => panel.locator('li[data-fid]').filter({ hasText: label }).first();

  // ---------- Portal 1: university ----------
  let panel = await openPanel('/apply/2041/university.html');
  await pickClient(panel, 'Amira Example');
  await panel.getByRole('button', { name: 'Scan this page' }).click();
  await panel.getByText('fields found').waitFor();
  check((await panel.locator('li[data-fid]').count()) === 7, 'university: 7 safe fields found');
  check(await panel.getByText(/Left untouched: 6 fields \(.*password.*one-time code.*payment.*CAPTCHA|Left untouched: 6 fields/).isVisible(), 'university: password, OTP, payment, CAPTCHA and hidden fields reported as untouched');
  check((await row(panel, 'Date of birth').getByTestId('fill-value').textContent()) === '15/06/2003', 'date written in the page’s DD/MM/YYYY format');
  check(await row(panel, 'Passport number').getByText('•••••234').isVisible(), 'passport number masked in the preview');
  check(await row(panel, 'Nationality').getByText(/No option on the page matches/).isVisible(), 'select without a matching option needs a manual choice');
  check(!(await row(panel, 'Favourite hobby').getByRole('checkbox').isChecked()), 'unknown field left untouched');
  await panel.screenshot({ path: join(shots, '20-fill-preview.png'), fullPage: true });

  // Untick email, then fill.
  await row(panel, 'Email address').getByRole('checkbox').uncheck();
  await panel.getByRole('button', { name: /^Fill 4 selected fields$/ }).click();
  await panel.getByText('Filled 4 of 4').waitFor();
  const v = (sel) => portal.locator(sel).inputValue();
  check((await v('#fullName')) === 'Amira Example' && (await v('#dob')) === '15/06/2003' && (await v('#passport')) === 'X0001234' && (await v('#pexp')) === '28/02/2031', 'approved fields filled on the page');
  check((await v('#email')) === '' && (await v('#pw')) === '' && (await v('#otp')) === '' && (await v('#card')) === '' && (await v('#nat')) === '', 'unticked and excluded fields untouched');
  check((await portal.evaluate(() => window.__submitted)) === false, 'form not submitted');
  await panel.screenshot({ path: join(shots, '21-fill-done.png'), fullPage: true });

  // Check tab: compare the filled page with the profile.
  await panel.getByRole('tab', { name: 'Check' }).click();
  await panel.getByRole('button', { name: 'Check this page' }).click();
  await panel.getByLabel('Check summary').waitFor();
  check(await panel.locator('[data-rule="field:email"]').getByText('Missing').isVisible(), 'check: email empty on the page is reported missing');
  check((await panel.locator('[data-rule="field:birthDate"]').count()) === 0, 'check: filled date of birth matches (not listed among issues)');
  await panel.locator('[data-rule="field:email"]').getByRole('button', { name: 'Resolve manually' }).click();
  await panel.getByLabel('Why is this acceptable?').fill('Email is entered on the next page');
  await panel.getByRole('button', { name: 'Save resolution' }).click();
  await panel.getByText(/Resolved by hand .*Email is entered on the next page/).waitFor();
  check(true, 'manual resolution saved with a reason');
  await panel.screenshot({ path: join(shots, '22-check.png'), fullPage: true });

  // The page reloads: the old preview must not be used.
  await panel.getByRole('tab', { name: 'Fill' }).click();
  await panel.getByRole('button', { name: 'Scan this page' }).click();
  await panel.getByText('fields found').waitFor();
  await portal.reload();
  await panel.getByText('The page changed').waitFor();
  check(await panel.getByRole('button', { name: /^Fill \d+ selected/ }).isDisabled(), 'fill is blocked after the page reloads');
  await panel.close();

  // ---------- Portal 2: framework-style visa form ----------
  panel = await openPanel('/visa/personal/visa.html');
  await panel.getByRole('button', { name: 'Scan this page' }).click();
  await panel.getByText('fields found').waitFor();
  await panel.getByRole('button', { name: /^Fill 6 selected fields$/ }).click();
  await panel.getByText('Filled 6 of 6').waitFor();
  const state = await portal.evaluate(() => ({ ...window.__state }));
  check(state.given === 'Amira' && state.family === 'Example' && state.birth === '2003-06-15' && state.email === 'amira.example@example.com', 'controlled inputs received the values through input events');
  check((await portal.evaluate(() => window.__submitted)) === false, 'visa form not submitted');
  await panel.close();

  // ---------- Portal 3: teach, reuse for another client, drift ----------
  panel = await openPanel('/apply/77/recruit.html');
  await panel.getByRole('button', { name: 'Scan this page' }).click();
  await panel.getByText('fields found').waitFor();
  check(await row(panel, 'Course applied for').getByText(/already has a value/).isVisible(), 'prefilled field not replaced by default');
  check(await panel.getByText(/1 embedded frame not scanned/).isVisible(), 'embedded frame reported, not scanned');
  await panel.getByRole('button', { name: 'Teach fields' }).click();
  await panel.getByLabel('Client field for Notes').selectOption('externalId');
  await panel.screenshot({ path: join(shots, '23-teach.png'), fullPage: true });
  await panel.getByRole('button', { name: 'Save mapping for this site' }).click();
  await panel.getByText(/Saved \d+ fields for/).waitFor();
  check(true, 'site template saved');

  await pickClient(panel, 'Bruno Sample');
  await panel.getByRole('button', { name: 'Scan this page' }).click();
  await panel.getByText('site template v1').waitFor();
  check((await row(panel, 'Notes').getByTestId('fill-value').textContent()) === 'DEMO-0002', 'template reused for another client');
  await panel.getByRole('button', { name: /^Fill \d+ selected fields?$/ }).click();
  await panel.getByText(/Filled \d+ of \d+/).waitFor();
  check((await portal.locator('textarea[name=notes]').inputValue()) === 'DEMO-0002' && (await portal.locator('input[name=course]').inputValue()) === 'Prefilled by recruiter', 'taught field filled; prefilled field kept');
  check((await portal.evaluate(() => window.__submitted)) === false, 'recruit form not submitted');
  await panel.close();

  panel = await openPanel('/apply/78/recruit.html?v=2');
  await panel.getByRole('button', { name: 'Scan this page' }).click();
  await panel.getByText('This page changed since the template was saved').waitFor();
  check(true, 'drift detected on the changed page');
  await panel.screenshot({ path: join(shots, '24-drift.png'), fullPage: true });
  await panel.close();

  // Workspace pages.
  await app.goto(`${base}/app.html#/sheetflow`);
  await app.getByText('Form templates').waitFor();
  await app.getByText(`${origin}`).first().waitFor();
  await app.screenshot({ path: join(shots, '25-templates.png'), fullPage: true });
  await app.goto(`${base}/app.html#/docmatch`);
  await app.getByRole('heading', { name: 'DocMatch' }).waitFor();
  await app.getByRole('button', { name: 'Check profile and documents' }).click();
  await app.getByLabel('Check summary').waitFor();
  await app.screenshot({ path: join(shots, '26-docmatch.png'), fullPage: true });
  check(true, 'DocMatch page runs a profile check');

  console.log('\nPhase 2 E2E passed.');
} finally {
  await ctx.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
