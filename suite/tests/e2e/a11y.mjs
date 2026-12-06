/**
 * Phase 7 accessibility pass: runs axe-core (WCAG 2.1 A and AA rules) on every
 * workspace route, the popup and every side panel tab, in light and dark
 * colour schemes, with demo data loaded. Any violation fails the run.
 * Also checks keyboard basics: a skip link, visible focus, and that every
 * interactive element on the overview can be reached with Tab.
 *
 * axe-core is a dev dependency used only here; it is never bundled.
 */
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, '../../.output/chrome-mv3-e2e');
const shots = join(here, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arges-e2e-a11y-'));
const PASS = 'e2e vault passphrase one';
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

function check(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

const problems = [];
async function audit(page, name) {
  // Let React settle and lazy content render.
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(250);
  await page.evaluate(axeSource);
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')}${n.failureSummary ? ` — ${n.failureSummary.split('\n').slice(1, 2).join(' ').trim()}` : ''}`) }));
  });
  for (const v of res) problems.push({ page: name, ...v });
  console.log(`  ${res.length ? '✗' : '✓'} ${name}${res.length ? `: ${res.map((v) => v.id).join(', ')}` : ''}`);
}

const ctx = await chromium.launchPersistentContext(profile, {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  viewport: { width: 1440, height: 900 },
});

try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const base = `chrome-extension://${new URL(sw.url()).host}`;
  const app = await ctx.newPage();

  for (const scheme of ['light', 'dark']) {
    console.log(`\n${scheme} colour scheme`);
    await app.emulateMedia({ colorScheme: scheme });
    // The theme is an ARGES setting (light by default); set it the way Settings does.
    await sw.evaluate((t) => chrome.storage.local.set({ 'prefs.theme': t }), scheme);
    if (scheme === 'light') {
      await app.goto(`${base}/app.html#/overview`);
      await app.getByLabel('Passphrase', { exact: true }).waitFor();
      await audit(app, 'create vault');
      await app.getByLabel('Passphrase', { exact: true }).fill(PASS);
      await app.getByLabel('Confirm passphrase').fill(PASS);
      await app.getByRole('checkbox').check();
      await app.getByRole('button', { name: 'Create vault' }).click();
      await app.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
      await app.getByRole('button', { name: 'Add demo data' }).click();
      await app.waitForFunction(() => document.body.innerText.includes('Client added'));
    }
    const clientId = await app.evaluate(async () => {
      const req = indexedDB.open('arges-agency-suite');
      const db = await new Promise((r) => (req.onsuccess = () => r(req.result)));
      const q = db.transaction('clients').objectStore('clients').getAll();
      const rows = await new Promise((r) => (q.onsuccess = () => r(q.result)));
      return rows.find((c) => c.externalId === 'DEMO-0001').id;
    });
    const caseId = await app.evaluate(async (cid) => {
      const req = indexedDB.open('arges-agency-suite');
      const db = await new Promise((r) => (req.onsuccess = () => r(req.result)));
      const q = db.transaction('cases').objectStore('cases').getAll();
      const rows = await new Promise((r) => (q.onsuccess = () => r(q.result)));
      return rows.find((c) => c.clientId === cid).id;
    }, clientId);

    const routes = ['/overview', '/clients', `/clients/${clientId}`, `/cases/${caseId}`, '/tasks', '/relay', '/documents', '/sheetflow', '/docmatch', '/smartcopy', '/processbook', '/deskflow', '/portalwatch', '/replyflow', '/settings', '/backup'];
    for (const r of routes) {
      await app.goto(`${base}/app.html#${r}`);
      await app.locator('h1').first().waitFor();
      await audit(app, `${scheme} ${r}`);
    }
    // Client detail tabs.
    await app.goto(`${base}/app.html#/clients/${clientId}`);
    for (const t of ['Cases', 'Documents', 'Data', 'Communications', 'Tasks', 'Activity']) {
      const tab = app.getByRole('tab', { name: t, exact: true });
      if (await tab.count()) {
        await tab.click();
        await audit(app, `${scheme} client › ${t}`);
      }
    }
    // Dialogs.
    await app.goto(`${base}/app.html#/relay`);
    await app.getByRole('button', { name: 'Connect Relay' }).click();
    await audit(app, `${scheme} relay › connect dialog`);
    await app.keyboard.press('Escape');
    await app.getByRole('button', { name: 'Add email by hand' }).click();
    await audit(app, `${scheme} relay › add by hand dialog`);
    await app.keyboard.press('Escape');

    const popup = await ctx.newPage();
    await popup.setViewportSize({ width: 360, height: 600 });
    await popup.emulateMedia({ colorScheme: scheme });
    await popup.goto(`${base}/popup.html`);
    await popup.locator('body *').first().waitFor();
    await audit(popup, `${scheme} popup`);
    await popup.close();

    const panel = await ctx.newPage();
    await panel.setViewportSize({ width: 400, height: 900 });
    await panel.emulateMedia({ colorScheme: scheme });
    await panel.goto(`${base}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Fill' }).waitFor();
    for (const t of ['Fill', 'Copy', 'Check', 'Watch', 'Reply']) {
      await panel.getByRole('tab', { name: t }).click();
      await audit(panel, `${scheme} side panel › ${t}`);
    }
    await panel.close();
  }

  if (problems.length) {
    const seenNodes = new Set();
    console.log('\nAccessibility violations (unique elements):');
    for (const p of problems) for (const n of p.nodes) {
      const k = `${p.id} ${n}`;
      if (seenNodes.has(k)) continue;
      seenNodes.add(k);
      console.log(`- [${p.impact}] ${p.id} (${p.page}): ${n}`);
    }
  }

  // ---------- keyboard basics ----------
  console.log('\nkeyboard');
  await app.emulateMedia({ colorScheme: 'light' });
  await sw.evaluate(() => chrome.storage.local.set({ 'prefs.theme': 'light' }));
  await app.goto(`${base}/app.html#/overview`);
  await app.reload();
  await app.getByRole('heading', { name: 'Overview' }).waitFor();
  await app.keyboard.press('Tab');
  const first = await app.evaluate(() => ({ text: document.activeElement?.textContent?.trim(), href: document.activeElement?.getAttribute('href') }));
  check(/skip/i.test(first.text ?? ''), `first Tab lands on a skip link (${first.text})`);
  await app.keyboard.press('Enter');
  const inMain = await app.evaluate(() => !!document.activeElement?.closest('main') || document.activeElement?.tagName === 'MAIN');
  check(inMain, 'skip link moves focus to the main content');
  check(app.url().endsWith('#/overview'), 'skip link keeps the current page (hash routing intact)');
  // Focus is visible: the focused element gets an outline or ring.
  await app.keyboard.press('Tab');
  const ring = await app.evaluate(() => {
    const el = document.activeElement;
    const st = getComputedStyle(el);
    return (st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) > 0) || st.boxShadow !== 'none';
  });
  check(ring, 'focused element shows a visible focus indicator');
  // Every visible button, link and field on the overview is reachable by Tab.
  const SEL = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const total = await app.evaluate((sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).length, SEL);
  for (let i = 0; i < total + 5; i++) {
    await app.keyboard.press('Tab');
    await app.evaluate(() => document.activeElement?.setAttribute('data-a11y-seen', ''));
  }
  const missed = await app.evaluate(
    (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length && !e.hasAttribute('data-a11y-seen')).map((e) => e.outerHTML.slice(0, 100)),
    SEL,
  );
  check(missed.length === 0, `all ${total} interactive elements on the overview are reachable with Tab${missed.length ? `; missed: ${missed.join(' | ')}` : ''}`);

  await app.screenshot({ path: join(shots, '70-a11y-overview.png') });

  if (problems.length) {
    throw new Error(`FAILED: ${problems.length} accessibility violation(s)`);
  }
  console.log('\nAccessibility E2E passed.');
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
