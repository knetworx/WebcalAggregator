/**
 * End-to-end check of the Chrome extension against a mock Google Calendar settings page.
 *
 *   npm i -D playwright          (once; downloads Chromium unless PLAYWRIGHT_BROWSERS_PATH is set)
 *   npm run test:e2e
 *
 * What it does:
 *   1. starts a fake upstream ICS provider and a real aggregator server
 *   2. launches Chromium with the unpacked extension and points it at that server
 *   3. serves a mock calendar.google.com settings page (route interception) so the
 *      content script injects its nav entries and dialog
 *   4. creates an aggregate through the dialog, verifies the feed, edits it, checks
 *      the "From URL" pre-fill, and writes screenshots to extension/test/screenshots/
 */
import { chromium } from 'playwright';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { Store } from '../../server/store.js';
import { FeedFetcher } from '../../server/fetcher.js';
import { createServer } from '../../server/node-server.js';
import { loadConfig } from '../../server/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionPath = path.resolve(here, '..');
const shotDir = path.join(here, 'screenshots');
await fs.mkdir(shotDir, { recursive: true });
const API_KEY = 'e2e-key';

function ics(name, uid, summary) {
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:${name}\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20260915T030000Z\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
}

// ---- fake upstream provider -------------------------------------------------------
const feeds = {
  '/wolves.ics': ics('Ice Wolves', 'w1', 'Wolves vs Rockets'),
  '/sharks.ics': ics('Sharks', 's1', 'Sharks vs Kings'),
  '/physio.ics': ics('Physio', 'p1', 'Physio appt'),
};
const upstream = http.createServer((req, res) => {
  const body = feeds[req.url];
  if (!body) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/calendar' });
  res.end(body);
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

// ---- aggregator server ------------------------------------------------------------
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webcal-e2e-'));
const config = loadConfig({ apiKey: API_KEY, dataFile: path.join(tmp, 'data.json'), allowPrivateUrls: true, publicBaseUrl: '' });
const store = await new Store(config.dataFile).load();
const fetcher = new FeedFetcher({ ttlMs: 1000 });
const server = createServer({ config, store, fetcher, log: { info() {}, warn() {}, error: console.error } });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const serverUrl = `http://127.0.0.1:${server.address().port}`;

// ---- mock Google Calendar pages ---------------------------------------------------
const navItem = (label) => `<div role="tab" class="g-item" jsaction="click:foo" jsname="x1"><span class="g-label">${label}</span></div>`;
const settingsPage = (main) => `<!doctype html><html><head><meta charset="utf-8"><title>Settings - Google Calendar</title>
<style>
  body{margin:0;font:14px "Google Sans",Roboto,Arial;background:#131314;color:#e3e3e3}
  .layout{display:flex;min-height:100vh}
  nav{width:260px;padding:16px 8px;border-right:1px solid #444746}
  .g-head{padding:10px 12px;font-weight:500;color:#c4c7c5}
  .g-item{padding:10px 24px;border-radius:0 24px 24px 0;cursor:pointer}
  .g-item:hover{background:rgba(232,234,237,.08)}
  main{flex:1;padding:32px}
  input{width:420px;padding:12px;font:inherit;background:#2b2c2e;color:#e3e3e3;border:1px solid #444746;border-radius:8px}
  button{padding:10px 20px;border-radius:24px;border:none;background:#a8c7fa;color:#062e6f;font:inherit;font-weight:500;margin-top:16px}
</style></head><body><div class="layout">
<nav role="navigation"><div role="tablist">
  ${navItem('General')}
  <div role="heading" class="g-head" jsname="h">Add calendar</div>
  ${navItem('Subscribe to calendar')}
  ${navItem('Create new calendar')}
  ${navItem('Browse calendars of interest')}
  ${navItem('From URL')}
  ${navItem('Import &amp; export')}
  <div role="heading" class="g-head"><span>Settings for my calendars</span></div>
  ${navItem('Nick (Personal)')}
  ${navItem('Birthdays')}
  <div role="heading" class="g-head"><span>Settings for other calendars</span></div>
  ${navItem('Holidays in Canada')}
</div></nav>
<main>${main}</main></div>
<script>
  // Emulate Google's SPA nav: clicking "From URL" swaps the URL and main content without reload.
  document.querySelectorAll('[role=tab]').forEach(t => t.addEventListener('click', () => {
    if (t.textContent.trim() === 'From URL') { history.pushState({}, '', '/calendar/u/0/r/settings/addbyurl'); document.querySelector('main').innerHTML = ${JSON.stringify(addByUrlMain())}; }
  }));
</script></body></html>`;
function addByUrlMain() {
  return `<h2>From URL</h2><label>URL of calendar<br><input type="text" aria-label="URL of calendar" id="url"></label><br><button id="add">Add calendar</button>`;
}
const createMain = `<h2>Create new calendar</h2><label>Name<br><input type="text" aria-label="Name"></label>`;

// ---- browser ----------------------------------------------------------------------
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'webcal-e2e-profile-'));
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  colorScheme: 'dark',
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
});

let failed = false;
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  await sw.evaluate(async ({ serverUrl, apiKey }) => {
    await chrome.storage.sync.set({ serverUrl, apiKey });
  }, { serverUrl, apiKey: API_KEY });

  await context.route('https://calendar.google.com/**', (route) => {
    const url = new URL(route.request().url());
    const main = url.pathname.endsWith('/addbyurl') ? addByUrlMain() : createMain;
    route.fulfill({ status: 200, contentType: 'text/html', body: settingsPage(main) });
  });

  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('  [browser]', m.text()); });
  await page.goto('https://calendar.google.com/calendar/u/0/r/settings/createcalendar');

  // 1. nav entry injected under "Add calendar", cloned from Google's node
  const createNav = page.locator('[data-wa-nav="create"]');
  await createNav.waitFor({ timeout: 10000 });
  assert.equal((await createNav.textContent()).trim(), 'Aggregate calendar');
  assert.ok(await createNav.evaluate((el) => el.classList.contains('g-item') && !el.hasAttribute('jsaction')));
  await page.screenshot({ path: path.join(shotDir, '1-settings-nav.png') });
  console.log('✓ nav entry injected');

  // 2. open dialog, create an aggregate with two subscriptions
  await createNav.click();
  const dialog = page.locator('.wa-dialog');
  await dialog.waitFor();
  await dialog.locator('#wa-name').fill('Hockey');
  const urls = dialog.locator('input[type="url"]');
  await urls.nth(0).fill(`${upstreamUrl}/wolves.ics`);
  await urls.nth(0).blur();
  await urls.nth(1).fill(`${upstreamUrl}/sharks.ics`);
  await urls.nth(1).blur();
  // label auto-suggested from the upstream calendar name
  await page.waitForFunction(() => document.querySelectorAll('.wa-dialog .wa-input-label')[0]?.value === 'Ice Wolves', null, { timeout: 5000 });
  await page.screenshot({ path: path.join(shotDir, '2-create-dialog.png') });
  await dialog.getByRole('button', { name: 'Create calendar' }).click();
  await dialog.getByText('Aggregate calendar created').waitFor();
  const link = await dialog.locator('.wa-link').inputValue();
  assert.match(link, /^webcal:\/\/127\.0\.0\.1:\d+\/cal\/[0-9a-f]{48}\/hockey\.ics$/);
  await page.screenshot({ path: path.join(shotDir, '3-created.png') });
  console.log('✓ aggregate created:', link);

  const [agg] = store.list();
  assert.equal(agg.name, 'Hockey');
  assert.equal(agg.sources.length, 2);
  assert.equal(agg.sources[0].name, 'Ice Wolves');

  // 3. feed serves both upstreams
  let feed = await (await fetch(link.replace('webcal://', 'http://'))).text();
  assert.ok(feed.includes('SUMMARY:Wolves vs Rockets') && feed.includes('SUMMARY:Sharks vs Kings'));
  console.log('✓ feed merges both subscriptions');

  // 4. "Aggregate calendars" section appears in the nav with the new entry
  const aggNav = page.locator('[data-wa-nav="agg"]');
  await aggNav.waitFor();
  assert.equal((await aggNav.textContent()).trim(), 'Hockey');
  assert.equal((await page.locator('[data-wa-nav="header"]').textContent()).trim(), 'Aggregate calendars');

  // 5. "Add to this Google Calendar" navigates to From URL and pre-fills the field
  await dialog.getByRole('button', { name: 'Add to this Google Calendar' }).click();
  await page.waitForURL(/addbyurl/);
  await page.waitForFunction((expected) => document.querySelector('#url')?.value === expected, link.replace('webcal://', 'http://'), { timeout: 10000 });
  await page.locator('.wa-toast').waitFor();
  await page.screenshot({ path: path.join(shotDir, '4-from-url-prefilled.png') });
  console.log('✓ From URL field pre-filled');

  // 6. reopen from the nav, add a third subscription, save; same link now includes it
  await page.goto('https://calendar.google.com/calendar/u/0/r/settings/createcalendar');
  await page.locator('[data-wa-nav="agg"]').waitFor({ timeout: 10000 });
  await page.locator('[data-wa-nav="agg"]').click();
  await dialog.waitFor();
  await dialog.getByText('Shareable link').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.wa-chip-ok').length === 2, null, { timeout: 10000 });
  await dialog.getByRole('button', { name: 'Add another subscription' }).click();
  await dialog.locator('input[type="url"]').nth(2).fill(`${upstreamUrl}/physio.ics`);
  await dialog.locator('.wa-input-label').nth(2).fill('Physio');
  await dialog.locator('.wa-checkbox input').check();
  await page.screenshot({ path: path.join(shotDir, '5-edit-dialog.png') });
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.getByText('Saved.').waitFor();
  assert.equal(store.list()[0].sources.length, 3);
  assert.equal(store.list()[0].sources[2].prefix, 'Physio: ');
  await new Promise((r) => setTimeout(r, 1100)); // let the 1s cache TTL expire
  feed = await (await fetch(link.replace('webcal://', 'http://'))).text();
  assert.ok(feed.includes('SUMMARY:Physio: Physio appt'), 'new subscription appears at the same link');
  assert.equal(await dialog.locator('.wa-link').inputValue(), link, 'link unchanged after editing');
  console.log('✓ subscription added without changing the link');

  // 7. remove the first subscription and confirm it's gone
  await dialog.locator('.wa-source .wa-iconbtn').nth(0).click();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.getByText('Saved.').waitFor();
  assert.equal(store.list()[0].sources.length, 2);
  await new Promise((r) => setTimeout(r, 1100));
  feed = await (await fetch(link.replace('webcal://', 'http://'))).text();
  assert.ok(!feed.includes('Wolves vs Rockets') && feed.includes('Sharks vs Kings'));
  console.log('✓ subscription removed');

  // 8. popup works standalone
  const popup = await context.newPage();
  const extId = new URL(sw.url()).host;
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.locator('.wa-card-title').waitFor();
  assert.equal((await popup.locator('.wa-card-title').textContent()).trim(), 'Hockey');
  await popup.screenshot({ path: path.join(shotDir, '6-popup.png') });
  console.log('✓ popup lists aggregates');

  console.log('\nAll extension e2e checks passed.');
} catch (err) {
  failed = true;
  console.error('\nE2E FAILED:', err);
} finally {
  await context.close();
  server.close();
  upstream.close();
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.rm(profile, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
