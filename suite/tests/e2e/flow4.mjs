/**
 * Phase 4 gate in real Chromium: DeskFlow restore (correct client group,
 * unrelated tabs preserved, tokens not saved, closed tabs reopened without
 * duplicates, archive keeps the client) and ReplyFlow draft-only actions
 * (missing deadline blocks copy, insert into Gmail-like and WhatsApp-like
 * compose boxes never sends, client switch discards the draft, unsupported
 * pages fall back to copy).
 *
 * Uses the e2e build (127.0.0.1 host access, "tabs" granted up front, ?tabId=
 * override, compose adapters also accept /compose/* fixture pages on 127.0.0.1).
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, '../../.output/chrome-mv3-e2e');
const shots = join(here, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arges-e2e-p4-'));
const PASS = 'e2e vault passphrase one';

function check(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

const SENT_GUARD = `<script>
  window.__sent = 0;
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && e.target.closest && e.target.closest('footer')) window.__sent++; }, true);
  document.addEventListener('submit', (e) => { e.preventDefault(); window.__sent++; }, true);
</script>`;
const PAGES = {
  gmail: `<!doctype html><title>Inbox - Gmail (fixture)</title>
<div role="dialog"><form>
  <input name="to" aria-label="To" value="amira.example@example.com">
  <input name="subjectbox" aria-label="Subject" placeholder="Subject">
  <div aria-label="Message Body" role="textbox" contenteditable="true" g_editable="true" style="min-height:120px;border:1px solid #ccc"><div><br></div><div>-- <br>Agency signature</div></div>
  <button type="button" onclick="window.__sent++">Send</button>
</form></div>${SENT_GUARD}`,
  whatsapp: `<!doctype html><title>WhatsApp (fixture)</title>
<main><div>Chat with Amira</div></main>
<footer><div contenteditable="true" role="textbox" aria-label="Type a message" style="min-height:40px;border:1px solid #ccc"></div>
<button type="button" aria-label="Send" onclick="window.__sent++">Send</button></footer>${SENT_GUARD}`,
};

const server = createServer((req, res) => {
  const path = (req.url ?? '').split('?')[0];
  const m = /^\/compose\/(gmail|whatsapp)$/.exec(path);
  if (m) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGES[m[1]]);
  const p = /^\/page\/([\w-]+)$/.exec(path);
  if (p) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Fixture ${p[1]}</title><h1>${p[1]}</h1>`);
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
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base }).catch(() => {});

  const app = await ctx.newPage();
  await app.goto(`${base}/app.html#/overview`);
  await app.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await app.getByLabel('Confirm passphrase').fill(PASS);
  await app.getByRole('checkbox').check();
  await app.getByRole('button', { name: 'Create vault' }).click();
  await app.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 30_000 });
  await app.getByRole('button', { name: 'Add demo data' }).click();
  await app.waitForFunction(() => document.body.innerText.includes('Client added'));

  // An unrelated tab (in its own group) and a reference tab with a session id in its address.
  const news = await ctx.newPage();
  await news.goto(`${origin}/page/news`);
  const ref = await ctx.newPage();
  await ref.goto(`${origin}/page/reference?topic=visa&session=SECRET-SESSION`);
  const tabsBefore = await sw.evaluate(async (o) => {
    const tabs = await chrome.tabs.query({});
    const n = tabs.find((t) => t.url === `${o}/page/news`);
    const gid = await chrome.tabs.group({ tabIds: [n.id] });
    await chrome.tabGroups.update(gid, { title: 'Personal' });
    return { newsId: n.id, gid, count: tabs.length };
  }, origin);

  // ---------- DeskFlow ----------
  await app.bringToFront();
  await app.goto(`${base}/app.html#/deskflow`);
  await app.getByRole('button', { name: 'New workspace' }).first().click();
  await app.getByLabel('Client', { exact: true }).selectOption({ label: 'DEMO-0001 · Amira Example' });
  await app.getByLabel('Workspace name').fill('Northbridge');
  await app.getByRole('button', { name: 'Create workspace' }).click();
  await app.getByRole('heading', { name: 'Northbridge' }).waitFor();

  await app.getByLabel('Add a link').fill(`${origin}/page/portal?step=2&token=SECRET-TOKEN`);
  await app.getByRole('button', { name: 'Add link' }).click();
  await app.getByText(/Saved without: “token” parameter/).waitFor();
  check(await app.locator(`tr[data-link="${origin}/page/portal?step=2"]`).isVisible(), 'link saved without its token parameter');
  await app.getByLabel('Add a link').fill(`${origin}/page/university`);
  await app.getByRole('button', { name: 'Add link' }).click();
  await app.locator(`tr[data-link="${origin}/page/university"]`).waitFor();

  await app.getByRole('button', { name: 'Save open tabs' }).click();
  const modal = app.getByRole('dialog', { name: 'Save open tabs to this workspace' });
  await modal.getByText('Removed before saving: “session” parameter.').waitFor();
  check(await modal.getByText('Fixture news').isVisible(), 'open tabs listed for saving');
  await modal.locator('li').filter({ hasText: 'Fixture reference' }).getByRole('checkbox').first().check();
  await app.screenshot({ path: join(shots, '40-deskflow-save-tabs.png') });
  await modal.getByRole('button', { name: 'Save 1 link' }).click();
  await app.locator(`tr[data-link="${origin}/page/reference?topic=visa"]`).waitFor();
  check((await app.locator('tr[data-link*="SECRET"]').count()) === 0, 'saved tab address has no session token');
  await app.screenshot({ path: join(shots, '41-deskflow.png'), fullPage: true });

  // Restore: one group titled with the client ID, holding exactly the saved links.
  await app.getByRole('button', { name: 'Restore' }).click();
  await app.getByText(/Opened 3 tabs in the “Northbridge” group/).waitFor();
  const groupState = () =>
    sw.evaluate(async () => {
      const groups = await chrome.tabGroups.query({});
      const tabs = await chrome.tabs.query({});
      return groups.map((g) => ({ title: g.title, urls: tabs.filter((t) => t.groupId === g.id).map((t) => t.pendingUrl || t.url) }));
    });
  let gs = await groupState();
  const ws = gs.find((g) => g.title === 'DEMO-0001 · Northbridge');
  check(!!ws, 'restored into a tab group named for the client');
  check(JSON.stringify(ws.urls) === JSON.stringify([`${origin}/page/portal?step=2`, `${origin}/page/university`, `${origin}/page/reference?topic=visa`]), 'group holds the saved links in order');
  const personal = gs.find((g) => g.title === 'Personal');
  check(personal && personal.urls.length === 1 && personal.urls[0] === `${origin}/page/news`, 'unrelated tab and its group untouched');
  check(!(await ref.isClosed()) && ref.url().includes('session=SECRET-SESSION'), 'the original reference tab was not closed or changed');

  // Close one restored tab (as a user would), then restore again: only it reopens.
  await sw.evaluate(async (o) => {
    const t = (await chrome.tabs.query({})).find((x) => x.url === `${o}/page/university` || x.pendingUrl === `${o}/page/university`);
    await chrome.tabs.remove(t.id);
  }, origin);
  await app.bringToFront();
  await app.waitForTimeout(300);
  await app.getByRole('button', { name: 'Restore' }).click();
  await app.getByText(/Opened 1 tab in the “Northbridge” group; 2 already open/).waitFor();
  gs = await groupState();
  check(gs.find((g) => g.title === 'DEMO-0001 · Northbridge').urls.length === 3, 'a closed tab was reopened in the same group, no duplicates');
  const total = await sw.evaluate(async () => (await chrome.tabs.query({})).length);
  check(total === tabsBefore.count + 3, 'no other tabs opened or closed');

  // Archive keeps the client.
  await app.getByRole('button', { name: 'Archive' }).click();
  await app.getByText('This workspace is archived.').waitFor();
  await app.goto(`${base}/app.html#/clients`);
  await app.getByText('Amira Example').first().waitFor();
  check(await app.getByText('Amira Example').first().isVisible(), 'archiving the workspace kept the client');

  // ---------- ReplyFlow (workspace) ----------
  await app.goto(`${base}/app.html#/replyflow`);
  await app.getByRole('navigation', { name: 'Templates' }).waitFor();
  check((await app.getByRole('navigation', { name: 'Templates' }).getByRole('button').count()) === 6, 'six built-in templates');
  await app.getByLabel('Agency name').fill('Example Agency');
  await app.getByLabel('Your name').fill('Sara Agent');
  await app.getByRole('button', { name: 'Save details' }).click();
  await app.getByText('Saved.').waitFor();
  await app.getByRole('button', { name: 'New template' }).click();
  await app.getByLabel('Template title').fill('Deadline reminder');
  await app.getByLabel('Subject').first().fill('Deadline for {{case.institution}}');
  await app.getByLabel('Message template').fill('Dear {{client.givenName}}, please reply by {{case.deadline}}.');
  await app.getByRole('button', { name: 'Save template' }).click();
  await app.getByText('Saved as version 1.').waitFor();
  const preview = app.locator('section').filter({ has: app.getByRole('heading', { name: 'Preview for a client' }) });
  const picker = preview.getByRole('combobox', { name: 'Client' });
  await picker.click();
  await picker.fill('Amira');
  await app.getByRole('option', { name: /Amira Example/ }).click();
  await preview.getByLabel('Message').waitFor();
  check((await preview.getByLabel('Message').inputValue()).startsWith('Dear Amira, please reply by '), 'preview filled with the client and case');
  await preview.getByLabel('Case').selectOption({ label: 'No case' });
  await preview.getByText('Fill in or remove before copying').waitFor();
  check(await preview.getByText('Case deadline').isVisible(), 'missing deadline flagged');
  check(await preview.getByRole('button', { name: 'Copy message' }).isDisabled(), 'copy blocked while a value is missing');
  await preview.getByLabel('Message').fill('Dear Amira, please reply by Friday.');
  await preview.getByLabel('Subject').fill('Deadline');
  check(await preview.getByRole('button', { name: 'Copy message' }).isEnabled(), 'copy allowed once the draft is fixed by hand');
  await app.screenshot({ path: join(shots, '42-replyflow.png'), fullPage: true });

  // ---------- ReplyFlow (side panel) ----------
  const tabIdOf = async (url) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const gmail = await ctx.newPage();
  await gmail.goto(`${origin}/compose/gmail`);
  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: 400, height: 1000 });
  await panel.goto(`${base}/sidepanel.html?tabId=${await tabIdOf(gmail.url())}`);
  await panel.getByRole('tab', { name: 'Reply' }).click();
  const pick = async (name) => {
    const box = panel.getByRole('combobox', { name: 'Client' });
    await box.click();
    await box.fill(name);
    await panel.getByRole('option', { name: new RegExp(name) }).click();
  };
  await pick('Amira Example');
  await panel.getByLabel('Template').selectOption({ label: 'Documents still needed' });
  await panel.getByLabel('Message').waitFor();
  check((await panel.getByLabel('Case').locator('option:checked').textContent()).startsWith('Northbridge'), 'the open case with the nearest deadline is chosen by default');
  // The case's checklist loads after the template; wait for the message to settle.
  let body = '';
  for (let i = 0; i < 50 && !body.includes('- English test result'); i++) {
    body = await panel.getByLabel('Message').inputValue();
    if (!body.includes('- English test result')) await panel.waitForTimeout(200);
  }
  check(body.includes('- English test result') && body.includes('- Statement of purpose') && !body.includes('Passport copy'), 'missing documents listed from the case checklist');
  await panel.getByRole('button', { name: 'Insert draft' }).click();
  await panel.getByText(/Draft inserted in Gmail/).waitFor();
  check((await gmail.locator('input[name=subjectbox]').inputValue()) === 'Documents needed for your Northbridge University (demo) application', 'Gmail subject filled');
  const gBody = await gmail.locator('[aria-label="Message Body"]').innerText();
  check(gBody.startsWith('Dear Amira,') && gBody.includes('Agency signature'), 'Gmail body inserted above the signature');
  check((await gmail.evaluate(() => window.__sent)) === 0, 'Gmail: nothing sent');
  await panel.screenshot({ path: join(shots, '43-reply-panel.png'), fullPage: true });

  // Client switch throws the draft away.
  await pick('Bruno Sample');
  await panel.getByLabel('Message').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  check((await panel.getByLabel('Template').inputValue()) === '' && (await panel.getByLabel('Message').count()) === 0, 'switching client discards the draft');

  // WhatsApp-like compose.
  const wa = await ctx.newPage();
  await wa.goto(`${origin}/compose/whatsapp`);
  await panel.goto(`${base}/sidepanel.html?tabId=${await tabIdOf(wa.url())}`);
  await panel.getByRole('tab', { name: 'Reply' }).click();
  await panel.getByLabel('Template').selectOption({ label: 'General follow-up' });
  await panel.getByLabel('Message').waitFor();
  await panel.getByRole('button', { name: 'Insert draft' }).click();
  await panel.getByText(/Draft inserted in WhatsApp Web/).waitFor();
  check((await wa.locator('footer [contenteditable]').innerText()).startsWith('Dear Bruno'), 'WhatsApp draft inserted');
  check((await wa.evaluate(() => window.__sent)) === 0, 'WhatsApp: nothing sent (no Enter, no Send click)');

  // Unsupported page: insert refused, copy offered.
  await panel.goto(`${base}/sidepanel.html?tabId=${await tabIdOf(`${origin}/page/news`)}`);
  await panel.getByRole('tab', { name: 'Reply' }).click();
  await panel.getByLabel('Template').selectOption({ label: 'General follow-up' });
  await panel.getByLabel('Message').waitFor();
  await panel.getByRole('button', { name: 'Insert draft' }).click();
  await panel.getByText(/ARGES can insert drafts in Gmail and WhatsApp Web\. Use Copy on other sites\./).waitFor();
  check(await panel.getByRole('button', { name: 'Copy message' }).isEnabled(), 'unsupported page offers copy instead');
  await panel.getByRole('button', { name: 'Copy message' }).click();
  await panel.getByText(/Message copied|did not allow copying/).waitFor();
  check(true, 'copy fallback responds');

  console.log('\nPhase 4 E2E passed.');
} finally {
  await ctx.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
