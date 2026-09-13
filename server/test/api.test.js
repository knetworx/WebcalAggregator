import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { Store } from '../store.js';
import { FeedFetcher } from '../fetcher.js';
import { createServer } from '../node-server.js';
import { loadConfig } from '../config.js';
import { unfold } from '../ical.js';

const API_KEY = 'test-key';
let upstream; // fake calendar provider
let upstreamUrl;
let server;
let baseUrl;
let tmpDir;
let feeds; // name -> ics text (mutable so tests can change upstream content)
let hits;

function ics(name, events) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `X-WR-CALNAME:${name}`,
    ...events.flatMap(([uid, summary]) => [
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTART:20260915T030000Z',
      `SUMMARY:${summary}`,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

async function api(method, p, body) {
  const res = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  feeds = {
    wolves: ics('Ice Wolves', [['w1', 'Wolves vs Rockets']]),
    physio: ics('Physio', [['p1', 'Physio appt']]),
    broken: 'this is not a calendar',
  };
  hits = {};
  upstream = http.createServer((req, res) => {
    const key = req.url.slice(1).replace(/\.ics$/, '');
    hits[key] = (hits[key] || 0) + 1;
    if (key === 'missing') {
      res.writeHead(404);
      return res.end('nope');
    }
    res.writeHead(200, { 'Content-Type': 'text/calendar' });
    res.end(feeds[key] ?? '');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'webcal-test-'));
  const config = loadConfig({
    apiKey: API_KEY,
    publicBaseUrl: 'https://cal.example.com',
    dataFile: path.join(tmpDir, 'aggregates.json'),
    allowPrivateUrls: true,
    cacheTtlMs: 60_000,
  });
  const store = await new Store(config.dataFile).load();
  const fetcher = new FeedFetcher({ ttlMs: config.cacheTtlMs, timeoutMs: 2000 });
  server = createServer({ config, store, fetcher, log: { info() {}, warn() {}, error: console.error } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.close();
  upstream?.close();
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

test('rejects requests without a valid API key', async () => {
  const res = await fetch(`${baseUrl}/api/aggregates`);
  assert.equal(res.status, 401);
  const bad = await fetch(`${baseUrl}/api/aggregates`, { headers: { Authorization: 'Bearer wrong' } });
  assert.equal(bad.status, 401);
});

test('health endpoint is public', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
});

test('create -> feed -> add source -> feed updates at the same URL -> remove source', async () => {
  const created = await api('POST', '/api/aggregates', {
    name: 'Hockey',
    sources: [{ url: `webcal://127.0.0.1:${upstream.address().port}/wolves.ics`, name: 'Wolves' }],
  });
  assert.equal(created.status, 201);
  const agg = created.body;
  assert.match(agg.feedUrl, /^https:\/\/cal\.example\.com\/cal\/[0-9a-f]{48}\/hockey\.ics$/);
  assert.equal(agg.webcalUrl, agg.feedUrl.replace('https://', 'webcal://'));
  assert.equal(agg.sources[0].url, `https://127.0.0.1:${upstream.address().port}/wolves.ics`); // webcal -> https

  // Our fake upstream is plain http, so point the source at http explicitly for fetching.
  const fixed = await api('PATCH', `/api/aggregates/${agg.id}/sources/${agg.sources[0].id}`, {
    url: `${upstreamUrl}/wolves.ics`,
  });
  assert.equal(fixed.status, 200);

  const feedPath = new URL(agg.feedUrl).pathname;
  let res = await fetch(`${baseUrl}${feedPath}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/calendar/);
  let lines = unfold(await res.text());
  assert.ok(lines.includes('X-WR-CALNAME:Hockey'));
  assert.ok(lines.includes('SUMMARY:Wolves vs Rockets'));
  assert.ok(!lines.includes('SUMMARY:Physio appt'));

  // Add a second subscription; the same feed URL must now include its events.
  const added = await api('POST', `/api/aggregates/${agg.id}/sources`, { url: `${upstreamUrl}/physio.ics`, prefix: '[Health] ' });
  assert.equal(added.status, 201);
  assert.equal(added.body.feedUrl, agg.feedUrl);
  assert.equal(added.body.sources.length, 2);

  res = await fetch(`${baseUrl}${feedPath}`);
  lines = unfold(await res.text());
  assert.ok(lines.includes('SUMMARY:Wolves vs Rockets'));
  assert.ok(lines.includes('SUMMARY:[Health] Physio appt'));

  // Status reports per-source fetch info.
  const status = await api('GET', `/api/aggregates/${agg.id}/status`);
  assert.equal(status.status, 200);
  assert.equal(status.body.sources.length, 2);
  assert.equal(status.body.sources[0].eventCount, 1);
  assert.equal(status.body.sources[0].calendarName, 'Ice Wolves');
  assert.equal(status.body.sources[1].error, null);

  // Remove the first source.
  const removed = await api('DELETE', `/api/aggregates/${agg.id}/sources/${added.body.sources[0].id}`);
  assert.equal(removed.status, 200);
  res = await fetch(`${baseUrl}${feedPath}`);
  lines = unfold(await res.text());
  assert.ok(!lines.includes('SUMMARY:Wolves vs Rockets'));
  assert.ok(lines.includes('SUMMARY:[Health] Physio appt'));

  // Token-only and HEAD variants work too.
  const token = agg.feedUrl.match(/\/cal\/([0-9a-f]+)\//)[1];
  assert.equal((await fetch(`${baseUrl}/cal/${token}.ics`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/cal/${token}`, { method: 'HEAD' })).status, 200);
});

test('upstream is cached within the TTL and a broken source does not break the feed', async () => {
  const created = await api('POST', '/api/aggregates', {
    name: 'Mixed',
    sources: [{ url: `${upstreamUrl}/physio.ics` }, { url: `${upstreamUrl}/broken.ics` }, { url: `${upstreamUrl}/missing.ics` }],
  });
  const feedPath = new URL(created.body.feedUrl).pathname;
  const before = hits.physio || 0;
  const res = await fetch(`${baseUrl}${feedPath}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-aggregate-failed'), '2');
  const lines = unfold(await res.text());
  assert.ok(lines.includes('SUMMARY:[Health] Physio appt') || lines.includes('SUMMARY:Physio appt'));
  await fetch(`${baseUrl}${feedPath}`);
  assert.equal(hits.physio, before + (before === 0 ? 1 : 0), 'second request served from cache');

  const status = await api('GET', `/api/aggregates/${created.body.id}/status`);
  assert.match(status.body.sources[1].error, /not an iCalendar/);
  assert.match(status.body.sources[2].error, /404/);
});

test('validation: bad URLs, empty names, unknown ids', async () => {
  assert.equal((await api('POST', '/api/aggregates', { name: '' })).status, 400);
  assert.equal((await api('POST', '/api/aggregates', { name: 'x', sources: [{ url: 'ftp://nope' }] })).status, 400);
  assert.equal((await api('POST', '/api/aggregates', { name: 'x', sources: [{ url: 'not a url' }] })).status, 400);
  assert.equal((await api('GET', '/api/aggregates/doesnotexist')).status, 404);
  assert.equal((await fetch(`${baseUrl}/cal/doesnotexist.ics`)).status, 404);
});

test('rotate-token changes the feed URL and invalidates the old one', async () => {
  const created = await api('POST', '/api/aggregates', { name: 'Rotate me', sources: [] });
  const oldPath = new URL(created.body.feedUrl).pathname;
  const rotated = await api('POST', `/api/aggregates/${created.body.id}/rotate-token`);
  assert.notEqual(rotated.body.feedUrl, created.body.feedUrl);
  assert.equal((await fetch(`${baseUrl}${oldPath}`)).status, 404);
  assert.equal((await fetch(`${baseUrl}${new URL(rotated.body.feedUrl).pathname}`)).status, 200);
});

test('delete removes the aggregate and its feed', async () => {
  const created = await api('POST', '/api/aggregates', { name: 'Temp', sources: [] });
  const feedPath = new URL(created.body.feedUrl).pathname;
  assert.equal((await api('DELETE', `/api/aggregates/${created.body.id}`)).status, 200);
  assert.equal((await api('GET', `/api/aggregates/${created.body.id}`)).status, 404);
  assert.equal((await fetch(`${baseUrl}${feedPath}`)).status, 404);
});

test('data persists across store reloads', async () => {
  const created = await api('POST', '/api/aggregates', { name: 'Persist', sources: [{ url: `${upstreamUrl}/wolves.ics` }] });
  const reloaded = await new Store(path.join(tmpDir, 'aggregates.json')).load();
  const found = reloaded.get(created.body.id);
  assert.ok(found);
  assert.equal(found.sources.length, 1);
  assert.equal(found.feedToken.length, 48);
});
