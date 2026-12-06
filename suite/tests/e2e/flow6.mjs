/**
 * Phase 6 gate in real Chromium: Relay.
 *  - Standalone: save an email from a Gmail-like page through the side panel;
 *    saving it again does not duplicate; the match is a suggestion that the
 *    employee confirms.
 *  - Connector: authorization (wrong password refused, right one connects),
 *    cursor sync, no false counts before connecting or after the server
 *    refuses the sign-in, account isolation in "Open in Gmail" links,
 *    ambiguous matches need a choice, and disconnect removes unlinked Relay
 *    mail while linked mail stays with its client.
 *
 * The Relay server is tests/fixtures/fake-relay.mjs (same API contract as
 * server/). Uses the e2e build (127.0.0.1 host access, ?tabId= override,
 * Gmail reader also accepts /mail/gmail on 127.0.0.1).
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeRelay } from '../fixtures/fake-relay.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, '../../.output/chrome-mv3-e2e');
const shots = join(here, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arges-e2e-p6-'));
const PASS = 'e2e vault passphrase one';

function check(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

const GMAIL = `<!doctype html><title>Your offer - office.agency@example.com - Gmail</title>
<h2 class="hP" data-legacy-thread-id="18e00aa0">Your offer from Northbridge</h2>
<div data-legacy-message-id="18e00aa1">
  <span class="gD" email="amira.example@example.com" name="Amira Example">Amira Example</span>
  <span class="g3" data-arges-date="2026-12-02T08:30:00Z" title="2 Dec 2026, 08:30">2 Dec</span>
  (collapsed earlier message, no body on screen)
</div>
<div data-legacy-message-id="18e00aa2">
  <span class="gD" email="amira.example@example.com" name="Amira Example">Amira Example</span>
  <span class="g2" email="office.agency@example.com">me</span>
  <span class="g3" data-arges-date="2026-12-03T09:00:00Z" title="3 Dec 2026, 09:00">3 Dec</span>
  <div class="a3s">Hello, I received the offer. PRIVATE-BODY-TEXT. Thanks, Amira</div>
</div>`;

const relay = createFakeRelay({ password: 'relay-pass' });
// One email that names two demo clients: must be a choice, never a pick.
relay.add({ account: 'student.b@example.com', msg_id: '18c0c1', ts: Date.parse('2026-12-04T10:00:00Z'), from_email: 'office@uni-b.example.edu', subject: 'Documents for DEMO-0001 and DEMO-0002', snippet: 'Two students' });

const server = createServer((req, res) => {
  const path = (req.url ?? '').split('?')[0];
  if (path === '/mail/gmail') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(GMAIL);
  if (path.startsWith('/api/')) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const out = relay.handle(req.method, req.url, req.headers, body);
      res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.json));
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const ctx = await chromium.launchPersistentContext(profile, {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  viewport: { width: 1440, height: 900 },
});

try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const base = `chrome-extension://${extId}`;
  const tabIdOf = (url) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);

  const app = await ctx.newPage();
  await app.goto(`${base}/app.html#/overview`);
  await app.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await app.getByLabel('Confirm passphrase').fill(PASS);
  await app.getByRole('checkbox').check();
  await app.getByRole('button', { name: 'Create vault' }).click();
  await app.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
  await app.getByRole('button', { name: 'Add demo data' }).click();
  await app.waitForFunction(() => document.body.innerText.includes('Client added'));
  check(await app.getByText('Not connected').isVisible(), 'overview: Relay inbox says "Not connected", not 0');

  // ---------- Standalone: save from Gmail ----------
  const gmail = await ctx.newPage();
  await gmail.goto(`${origin}/mail/gmail`);
  const panel = await ctx.newPage();
  await panel.goto(`${base}/sidepanel.html?tabId=${await tabIdOf(gmail.url())}`);
  await panel.getByRole('button', { name: 'Save email' }).click();
  await panel.getByText('Mailbox: office.agency@example.com').waitFor();
  check((await panel.locator('fieldset label').count()) === 1, 'only the open (expanded) message is offered');
  check(!(await panel.getByLabel(/Keep the message text/).isChecked()), 'keeping the text is off by default');
  check(await panel.getByText(/Looks like DEMO-0001 \(sender is the client\)/).isVisible(), 'match shown as a suggestion');
  await panel.screenshot({ path: join(shots, '60-save-email.png') });
  await panel.getByRole('button', { name: 'Save 1 email' }).click();
  await panel.getByText(/1 saved\. Link it to a client on the Relay page\./).waitFor();
  await panel.getByRole('button', { name: 'Save 1 email' }).click();
  await panel.getByText(/1 already saved \(updated, not duplicated\)/).waitFor();
  check(true, 'saving the same email again does not duplicate it');

  await app.bringToFront();
  await app.goto(`${base}/app.html#/relay`);
  const row = app.locator('tr[data-mail="Your offer from Northbridge"]');
  await row.waitFor();
  check((await app.locator('tr[data-mail]').count()) === 1, 'one saved email listed');
  check(await row.getByText('Suggested').isVisible(), 'not linked until confirmed: shows "Suggested"');
  await row.click();
  const preview = app.getByLabel('Email preview');
  check(!(await preview.getByText('PRIVATE-BODY-TEXT').isVisible()), 'message text was not stored');
  await preview.getByText(/Suggested because the sender is the client/).waitFor();
  await preview.getByRole('button', { name: 'Link to client' }).click();
  await app.getByText('Email linked.').waitFor();
  await row.locator('td').nth(3).getByText('DEMO-0001').waitFor();
  check(true, 'linked to DEMO-0001 after the click');

  // ---------- Connector ----------
  await app.getByRole('button', { name: 'Connect Relay' }).click();
  const dlg = app.getByRole('dialog', { name: 'Connect your Relay server' });
  await dlg.getByLabel('Server address').fill(origin);
  await dlg.getByLabel('Relay password').fill('wrong');
  await dlg.getByRole('button', { name: 'Connect' }).click();
  await dlg.getByText('That password is not right.').waitFor();
  check(true, 'wrong password refused');
  await dlg.getByLabel('Relay password').fill('relay-pass');
  await dlg.getByRole('button', { name: 'Connect' }).click();
  await app.getByText(/Last successful sync/).waitFor();
  await app.locator('tr[data-mail="Documents for DEMO-0001 and DEMO-0002"]').waitFor();
  check((await app.locator('tr[data-mail]').count()) === 8, 'cursor sync brought 7 Relay emails next to the saved one');
  check(relay.requests.some((r) => r.path === '/api/sync' && r.authed), 'sync used the Bearer sign-in');
  const stored = await app.evaluate(async () => {
    const req = indexedDB.open('arges-agency-suite');
    const db = await new Promise((r) => (req.onsuccess = () => r(req.result)));
    const all = (store) => new Promise((r) => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => r(q.result); });
    return JSON.stringify([await all('settings'), await all('mailLinks')]);
  });
  check(!stored.includes('relay-pass') && !stored.includes('student.a@example.com') && !stored.includes('Offer letter'), 'password never stored; mailbox addresses and subjects sealed');

  // Account isolation: each email opens its own mailbox.
  await app.locator('tr[data-mail="Offer letter ST-0001"]').click();
  const hrefA = await preview.getByRole('link', { name: 'Open in Gmail' }).getAttribute('href');
  check(hrefA.includes('authuser=student.a%40example.com') && hrefA.endsWith('#all/18c0a1') && !/\/u\/\d/.test(hrefA), 'student A email opens as student A');
  await app.locator('tr[data-mail="Missing transcript"]').click();
  const hrefB = await preview.getByRole('link', { name: 'Open in Gmail' }).getAttribute('href');
  check(hrefB.includes('authuser=student.b%40example.com'), 'student B email opens as student B');
  await app.getByRole('button', { name: /Student A/ }).click();
  check((await app.locator('tr[data-mail]').count()) === 3 && !(await app.locator('tr[data-mail="Missing transcript"]').count()), 'mailbox filter shows only that mailbox');
  await app.getByRole('button', { name: 'All mailboxes' }).click();

  // Text on demand, not stored.
  await app.locator('tr[data-mail="Offer letter ST-0001"]').click();
  await preview.getByRole('button', { name: 'Show full text' }).click();
  await preview.getByText(/your offer for ST-0001/).waitFor();
  check(await preview.getByRole('button', { name: 'Keep this text' }).isVisible(), 'full text shown on demand, kept only if asked');

  // Ambiguous: a choice, never a pick, and not in the bulk list.
  const amb = app.locator('tr[data-mail="Documents for DEMO-0001 and DEMO-0002"]');
  check(await amb.getByText('2 possible').isVisible(), 'email naming two clients is flagged "2 possible"');
  await amb.click();
  await preview.getByText('More than one client fits').waitFor();
  check((await preview.getByLabel('Client', { exact: true }).inputValue()) === '', 'no client preselected for an ambiguous email');
  await preview.getByRole('button', { name: /DEMO-0002/ }).click();
  await preview.getByRole('button', { name: 'Link to client' }).click();
  await app.getByText('Email linked.').waitFor();
  await amb.locator('td').nth(3).getByText('DEMO-0002').waitFor();
  check(true, 'employee picked DEMO-0002');
  await app.screenshot({ path: join(shots, '61-relay.png'), fullPage: true });

  await app.goto(`${base}/app.html#/overview`);
  await app.getByText(/\d+ unread/).waitFor();
  const unread = await app.getByText(/\d+ unread/).first().innerText();
  check(unread === '5 unread', `overview shows the Relay unread count while connected (${unread})`);

  // Server refuses the sign-in (password changed): no counts, sign in again.
  relay.revokeAll();
  await app.goto(`${base}/app.html#/relay`);
  await app.getByRole('button', { name: 'Refresh' }).click();
  await app.getByRole('button', { name: 'Sign in again' }).waitFor();
  check(!(await app.getByText(/\d+ unread/).count()), 'no unread counts while signed out');
  await app.goto(`${base}/app.html#/overview`);
  await app.getByText('Sign in again').waitFor();
  check(true, 'overview says "Sign in again" instead of a number');

  await app.goto(`${base}/app.html#/relay`);
  await app.getByRole('button', { name: 'Sign in again' }).click();
  const dlg2 = app.getByRole('dialog', { name: 'Sign in to Relay' });
  await dlg2.getByLabel('Relay password').fill('relay-pass');
  await dlg2.getByRole('button', { name: 'Connect' }).click();
  await app.getByText('Connected', { exact: true }).waitFor();
  check((await app.locator('tr[data-mail]').count()) === 8, 'signing in again kept the cursor: no duplicates');

  // Disconnect.
  await app.getByRole('button', { name: 'Disconnect' }).click();
  await app.getByRole('dialog', { name: 'Disconnect Relay?' }).getByRole('button', { name: 'Disconnect' }).click();
  await app.getByText(/Relay disconnected\. 6 unlinked Relay emails were removed/).waitFor();
  await app.waitForFunction(() => document.querySelectorAll('tr[data-mail]').length === 2);
  const left = await app.locator('tr[data-mail]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-mail')).sort());
  check(JSON.stringify(left) === JSON.stringify(['Documents for DEMO-0001 and DEMO-0002', 'Your offer from Northbridge']), 'linked emails stay; unlinked Relay emails removed');
  check(await app.getByRole('button', { name: 'Connect Relay' }).isVisible(), 'shows the disconnected state');
  const after = relay.requests.length;
  await app.reload();
  await app.locator('tr[data-mail]').first().waitFor();
  check(relay.requests.length === after, 'no calls to Relay after disconnect');
  await app.goto(`${base}/app.html#/overview`);
  await app.getByText('Not connected').waitFor();
  check(true, 'overview back to "Not connected"');

  // The client's Communications tab lists its linked email.
  await app.goto(`${base}/app.html#/clients`);
  await app.getByRole('link', { name: /Amira Example/ }).first().click();
  await app.getByRole('tab', { name: 'Communications' }).click();
  await app.getByRole('table', { name: 'Linked email' }).getByText('Your offer from Northbridge').waitFor();
  check(true, 'client Communications tab lists the linked email');

  console.log('\nPhase 6 E2E passed.');
} finally {
  await ctx.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
