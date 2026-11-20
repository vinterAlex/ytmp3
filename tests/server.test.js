import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../src/server.js';

async function startServer(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ytmp3-test-'));
  const app = createApp({ downloadDir: dir, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    app.locals.manager.stop();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { base, app, dir };
}

test('GET /api/health reports the binaries', async (t) => {
  const { base } = await startServer(t);
  const res = await fetch(`${base}/api/health`);
  assert.ok([200, 503].includes(res.status), `unexpected status ${res.status}`);
  const body = await res.json();
  assert.equal(typeof body.ok, 'boolean');
  assert.ok('ytdlp' in body && 'ffmpeg' in body);
});

test('POST /api/info rejects a non-YouTube link', async (t) => {
  const { base } = await startServer(t);
  const res = await fetch(`${base}/api/info`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://vimeo.com/123' }),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /YouTube/i);
});

test('POST /api/convert validates quality and URL', async (t) => {
  const { base } = await startServer(t);

  const badUrl = await fetch(`${base}/api/convert`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'not a link' }),
  });
  assert.equal(badUrl.status, 400);

  const badQuality = await fetch(`${base}/api/convert`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ', quality: '999' }),
  });
  assert.equal(badQuality.status, 400);
});

test('GET /api/maintenance reports the last nightly run', async (t) => {
  const probe = await fs.mkdtemp(path.join(os.tmpdir(), 'ytmp3-maint-'));
  const maintenanceFile = path.join(probe, 'maintenance.json');
  t.after(() => fs.rm(probe, { recursive: true, force: true }));

  const { base } = await startServer(t, { maintenanceFile });

  const never = await fetch(`${base}/api/maintenance`);
  assert.equal(never.status, 200);
  assert.equal((await never.json()).status, 'never');

  const lastRun = {
    status: 'ok',
    checkedAt: '2026-11-21T04:00:00Z',
    ytdlp: '2026.11.20',
    latestYtdlp: '2026.11.20',
    action: 'checked',
    selftest: 'passed',
    error: null,
  };
  await fs.writeFile(maintenanceFile, JSON.stringify(lastRun));

  const fresh = await fetch(`${base}/api/maintenance`);
  const body = await fresh.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.ytdlp, '2026.11.20');
  assert.equal(body.action, 'checked');

  const health = await fetch(`${base}/api/health`);
  const healthBody = await health.json();
  assert.equal(healthBody.maintenance.status, 'ok');
  assert.equal(healthBody.maintenance.checkedAt, '2026-11-21T04:00:00Z');
});

test('unknown jobs return 404 JSON', async (t) => {
  const { base } = await startServer(t);
  const job = await fetch(`${base}/api/jobs/does-not-exist`);
  assert.equal(job.status, 404);

  const file = await fetch(`${base}/api/jobs/does-not-exist/file`);
  assert.equal(file.status, 404);
});

test('the UI is served at the root', async (t) => {
  const { base } = await startServer(t);
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Convert to MP3/);
});

test('BASE_PATH mounts the UI and API under a prefix', async (t) => {
  const { base } = await startServer(t, { basePath: '/mp3' });

  const root = await fetch(`${base}/`);
  assert.equal(root.status, 404);

  const page = await fetch(`${base}/mp3/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /ytmp3/);

  const health = await fetch(`${base}/mp3/api/health`);
  assert.equal(health.status, 200);

  const redirect = await fetch(`${base}/mp3`, { redirect: 'manual' });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), '/mp3/');
});
