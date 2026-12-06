/**
 * Phase 5 gate in real Chromium.
 * PortalWatch: pick the status area from the side panel, baseline, one alert
 * per meaningful change, proposed case status, expired login and missing
 * area are not changes, pause stops checks.
 * ProcessBook: record clicks and field changes (no values, no password
 * fields), pause stops recording, screenshot cancel stores nothing, saved
 * screenshot is redacted (no original pixels), export → import round trip.
 *
 * Uses the e2e build (127.0.0.1 + <all_urls> host access for screenshots,
 * ?tabId= override, 1 s per-site throttle instead of 60 s).
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, '../../.output/chrome-mv3-e2e');
const shots = join(here, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arges-e2e-p5-'));
const PASS = 'e2e vault passphrase one';

function check(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

let portalState = 'review';
const STATUS = {
  review: '<div id="status"><b>Status:</b> Under review <small>Last updated 10:42</small></div>',
  review2: '<div id="status"><b>Status:</b> Under review <small>Last updated 11:15</small></div>',
  offer: '<div id="status"><b>Status:</b> Offer made <small>Last updated 12:03</small></div>',
  login: '<form><label>Username <input name="u"></label><label>Password <input type="password" name="p"></label><button>Sign in</button></form>',
  redesign: '<main><h1>New look!</h1><p class="state">Offer made</p></main>',
};
const FORM = `<!doctype html><title>Application form</title>
<h1>Application</h1>
<div id="secret" style="width:200px;height:60px;background:rgb(255,0,0)"></div>
<label for="email">Email</label> <input id="email" style="width:240px;height:30px">
<label for="pw">Password</label> <input id="pw" type="password">
<label><input type="checkbox" id="agree"> I agree to the terms</label>
<button type="button" id="help">Help</button>
<a href="/form2" id="next">Continue</a>`;
const FORM2 = `<!doctype html><title>Upload documents</title><h1>Upload documents</h1>
<div id="secret" style="width:200px;height:60px;background:rgb(255,0,0)"></div>
<label for="ref">Reference</label> <input id="ref" value="REF-SECRET-123" style="width:240px;height:30px">
<button type="button" id="done">Done</button>`;

const server = createServer((req, res) => {
  const path = (req.url ?? '').split('?')[0];
  const html = (b) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(b);
  if (path === '/portal/status') return html(`<!doctype html><title>Applicant portal</title><h1>My application</h1>${STATUS[portalState]}`);
  if (path === '/form') return html(FORM);
  if (path === '/form2') return html(FORM2);
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const ctx = await chromium.launchPersistentContext(profile, {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  acceptDownloads: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  viewport: { width: 1440, height: 900 },
});

try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const base = `chrome-extension://${new URL(sw.url()).host}`;
  const tabIdOf = async (url) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);

  const app = await ctx.newPage();
  await app.goto(`${base}/app.html#/overview`);
  await app.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await app.getByLabel('Confirm passphrase').fill(PASS);
  await app.getByRole('checkbox').check();
  await app.getByRole('button', { name: 'Create vault' }).click();
  await app.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
  await app.getByRole('button', { name: 'Add demo data' }).click();
  await app.waitForFunction(() => document.body.innerText.includes('Client added'));

  // ---------- PortalWatch: create a rule from the side panel ----------
  const portal = await ctx.newPage();
  await portal.goto(`${origin}/portal/status`);
  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: 400, height: 1000 });
  await panel.goto(`${base}/sidepanel.html?tabId=${await tabIdOf(portal.url())}`);
  const pick = async (name) => {
    const box = panel.getByRole('combobox', { name: 'Client' });
    await box.click();
    await box.fill(name);
    await panel.getByRole('option', { name: new RegExp(name) }).click();
  };
  await pick('Amira Example');
  await panel.getByRole('tab', { name: 'Watch' }).click();
  const picking = panel.getByRole('button', { name: 'Pick the status area' }).click();
  await panel.getByText('Click the status text on the page').waitFor();
  await portal.bringToFront();
  await portal.locator('#status').hover();
  await portal.locator('#status').click();
  await picking;
  await panel.getByTestId('watch-preview').waitFor();
  check((await panel.getByTestId('watch-preview').innerText()) === 'Status: Under review Last updated', 'picked area previewed with the time ignored');
  await panel.getByLabel('Case').selectOption({ label: 'Northbridge University (demo)' });
  await panel.getByLabel('Show a Chrome notification when it changes').uncheck();
  await panel.getByRole('button', { name: 'Save watch rule' }).click();
  await panel.getByText(/Watching “Application status”/).waitFor();
  await panel.screenshot({ path: join(shots, '50-watch-panel.png'), fullPage: true });

  // ---------- PortalWatch page ----------
  await app.bringToFront();
  await app.goto(`${base}/app.html#/portalwatch`);
  const row = app.locator('tr[data-rule="Application status"]');
  await row.waitFor();
  const health = async () => (await row.locator('td').nth(6).innerText()).trim();
  const checkNow = async () => {
    await app.waitForTimeout(1100); // per-site throttle (1 s in the test build)
    await row.getByRole('button', { name: /Check Application status now/ }).click();
    await app.getByRole('button', { name: /Check Application status now/ }).and(app.locator(':not([aria-busy])')).waitFor();
    await app.waitForTimeout(300);
  };
  portalState = 'review2';
  await portal.reload();
  await checkNow();
  check((await health()) === 'No change', 'only the timestamp changed: no change');
  check((await app.locator('[data-event]').count()) === 0, 'no alert for a timestamp change');

  portalState = 'offer';
  await portal.reload();
  await checkNow();
  await app.locator('[data-event="Application status"]').waitFor();
  check((await health()) === 'Changed', 'meaningful change detected');
  const ev = app.locator('[data-event="Application status"]');
  check((await ev.innerText()).includes('Offer made'), 'change shows before and after');
  await app.screenshot({ path: join(shots, '51-portalwatch.png'), fullPage: true });
  await checkNow();
  check((await app.locator('[data-event]').count()) === 1, 'unchanged snapshot does not alert again');
  await ev.getByRole('button', { name: 'Set case to “Decided”' }).click();
  await app.getByText('Case status set to Decided.').waitFor();
  check((await app.locator('[data-event]').count()) === 0, 'proposed status applied only on click; change marked reviewed');

  portalState = 'login';
  await portal.reload();
  await checkNow();
  check((await health()) === 'Login required', 'expired login marked unavailable');
  check((await app.locator('[data-event]').count()) === 0, 'login page is not a status change');

  portalState = 'redesign';
  await portal.reload();
  await checkNow();
  check((await health()) === 'Area not found', 'missing area reported, not mistaken for a status');

  await row.getByRole('button', { name: 'Pause Application status' }).click();
  await app.waitForTimeout(300);
  check((await health()) === 'Paused', 'paused rule shown as paused');
  check(await row.getByRole('button', { name: /Check Application status now/ }).isDisabled(), 'paused rule cannot be checked');
  const lastChecked = await row.locator('td').nth(4).innerText();
  portalState = 'offer';
  await portal.reload();
  await sw.evaluate(() => new Promise((r) => setTimeout(r, 1500)));
  check((await row.locator('td').nth(4).innerText()) === lastChecked, 'paused rule is not read');

  // ---------- ProcessBook: record ----------
  const form = await ctx.newPage();
  await form.goto(`${origin}/form`);
  await panel.goto(`${base}/sidepanel.html?tabId=${await tabIdOf(form.url())}`);
  await panel.getByRole('button', { name: 'Record', exact: true }).click();
  await panel.getByLabel('Guide title').fill('Submit an application');
  await panel.getByRole('button', { name: 'Record this tab' }).click();
  await panel.getByText('Recording', { exact: true }).waitFor();
  const steps = () => panel.getByRole('list', { name: 'Recorded steps' }).locator('li');

  await form.bringToFront();
  await form.locator('#email').fill('amira.private@example.com');
  await form.locator('#email').press('Tab');
  await form.locator('#pw').fill('Hunter2-secret');
  await form.locator('#pw').press('Tab');
  await form.locator('#agree').check();
  await panel.waitForTimeout(300);
  let texts = await steps().allInnerTexts();
  check(texts.some((t) => t.includes('Fill in “Email”')), 'field change recorded by its label');
  check(texts.some((t) => t.includes('Tick “I agree to the terms”')), 'checkbox click recorded');
  check(!texts.join(' ').includes('amira.private') && !texts.join(' ').includes('Hunter2'), 'typed values never recorded');
  check(!texts.join(' ').includes('Password'), 'password field excluded entirely');

  await panel.getByRole('button', { name: 'Pause' }).click();
  await panel.getByText('Paused: nothing is recorded').waitFor();
  const before = await steps().count();
  await form.locator('#help').click();
  await panel.waitForTimeout(300);
  check((await steps().count()) === before, 'pause stops recording');
  await panel.getByRole('button', { name: 'Resume' }).click();
  await form.locator('#next').click();
  await form.waitForURL(`${origin}/form2`);
  await panel.getByText('Go to “Upload documents”').waitFor();
  texts = await steps().allInnerTexts();
  check(texts.some((t) => t.includes('Click the “Continue” link')), 'click recorded after resume');
  check(!texts.some((t) => t.includes('Help')), 'click during pause not recorded');

  // Screenshot: cancel keeps nothing, then save a redacted one.
  await panel.getByRole('button', { name: 'Add screenshot' }).click();
  await panel.getByRole('button', { name: 'I understand' }).click();
  await panel.getByRole('button', { name: 'Add screenshot' }).click();
  await panel.getByRole('dialog', { name: 'Black out private details' }).waitFor();
  await panel.getByRole('button', { name: 'Cancel (keep nothing)' }).click();
  await panel.getByText('Screenshot discarded. Nothing was kept.').waitFor();
  check(!(await steps().allInnerTexts()).join(' ').includes('(screenshot)'), 'cancelled screenshot stores nothing');
  await panel.getByRole('button', { name: 'Add screenshot' }).click();
  await panel.getByRole('dialog', { name: 'Black out private details' }).waitFor();
  check((await panel.getByText(/1 blacked-out area/).count()) === 1, 'form field blacked out by default');
  await panel.screenshot({ path: join(shots, '52-redaction.png') });
  await panel.getByRole('button', { name: 'Save redacted screenshot' }).click();
  await panel.getByText('Redacted screenshot added to the last step.').waitFor();
  const refRect = await form.evaluate(() => {
    const r = document.querySelector('#ref').getBoundingClientRect();
    const s = document.querySelector('#secret').getBoundingClientRect();
    return { ref: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, secret: { x: s.left + 20, y: s.top + 20 }, vw: innerWidth };
  });
  await panel.getByRole('button', { name: 'Finish' }).click();
  await panel.getByText(/Saved “Submit an application” with \d+ steps/).waitFor();

  // ---------- ProcessBook page: export, check redaction, import ----------
  await app.bringToFront();
  await app.goto(`${base}/app.html#/processbook`);
  await app.getByRole('list', { name: 'Guides' }).getByText('Submit an application').click();
  await app.getByLabel('Step 1 title').waitFor();
  await app.screenshot({ path: join(shots, '53-processbook.png'), fullPage: true });
  const [dl] = await Promise.all([app.waitForEvent('download'), app.getByRole('button', { name: 'Export ZIP' }).click()]);
  const zipPath = await dl.path();
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const json = await zip.file('sop.json').async('string');
  check(!/amira\.private|Hunter2|REF-SECRET/.test(json + (await zip.file('sop.md').async('string')) + (await zip.file('sop.html').async('string'))), 'export holds no typed values');
  const imgName = Object.keys(zip.files).find((n) => n.startsWith('images/') && n.endsWith('.png'));
  check(!!imgName, 'export includes the screenshot');
  const b64 = Buffer.from(await zip.file(imgName).async('uint8array')).toString('base64');
  const px = await app.evaluate(
    async ({ b64, refRect }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const k = img.naturalWidth / refRect.vw;
      const at = (p) => Array.from(g.getImageData(Math.round(p.x * k), Math.round(p.y * k), 1, 1).data.slice(0, 3));
      return { field: at(refRect.ref), secret: at(refRect.secret) };
    },
    { b64, refRect },
  );
  check(px.field.every((v) => v === 0), 'redacted field is solid black in the exported image');
  check(px.secret[0] > 200 && px.secret[1] < 50, 'the rest of the screenshot is real (redaction, not a blank image)');

  await app.getByLabel('Import guide file').setInputFiles(zipPath);
  await app.getByText(/Imported “Submit an application”/).waitFor();
  check((await app.getByRole('list', { name: 'Guides' }).getByText('Submit an application').count()) === 2, 'export → import round trip');

  console.log('\nPhase 5 E2E passed.');
} finally {
  await ctx.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
