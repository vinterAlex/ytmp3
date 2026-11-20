/**
 * End-to-end test: real YouTube download, real ffmpeg conversion, real HTTP flow.
 * Needs network access and the binaries in bin/ (npm run setup) or on PATH.
 *
 *   npm run test:integration
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

import { createApp } from '../src/server.js';
import { ytdlpBinary, ffprobeBinary, ffmpegBinary } from '../src/binaries.js';

const execFileAsync = promisify(execFile);

// "Me at the zoo" — 19 seconds, public since 2005, ideal for a quick e2e run.
const TEST_URL = process.env.TEST_URL || 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

function toolWorks(binary, args) {
  try {
    execFileSync(binary, args, { stdio: 'ignore', timeout: 15_000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

const binariesReady =
  toolWorks(ytdlpBinary, ['--version']) &&
  toolWorks(ffmpegBinary, ['-version']) &&
  toolWorks(ffprobeBinary, ['-version']);

async function probe(file) {
  const { stdout } = await execFileAsync(
    ffprobeBinary,
    [
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name,bit_rate,sample_rate,channels',
      '-show_entries', 'format=format_name,duration,size',
      '-of', 'json',
      file,
    ],
    { windowsHide: true, timeout: 30_000 },
  );
  return JSON.parse(stdout);
}

test(
  'converts a real YouTube video to a 320 kbps MP3 through the API',
  { skip: !binariesReady && 'yt-dlp/ffmpeg/ffprobe not found — run npm run setup', timeout: 280_000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ytmp3-e2e-'));
    const app = createApp({ downloadDir: dir });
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

    // 1. Metadata lookup
    const infoRes = await fetch(`${base}/api/info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: TEST_URL }),
    });
    const infoText = await infoRes.text();
    assert.equal(infoRes.status, 200, infoText);
    const info = JSON.parse(infoText);
    assert.ok(info.title && info.title.length > 0);
    assert.ok(info.duration > 0);

    // 2. Start the conversion
    const startRes = await fetch(`${base}/api/convert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: TEST_URL, quality: '320', meta: info }),
    });
    const startText = await startRes.text();
    assert.equal(startRes.status, 202, startText);
    const job = JSON.parse(startText);
    assert.ok(job.id);
    assert.equal(job.quality, '320');

    // 3. Poll until done
    let current = job;
    const deadline = Date.now() + 240_000;
    while ((current.status === 'queued' || current.status === 'running') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const poll = await fetch(`${base}/api/jobs/${job.id}`);
      assert.equal(poll.status, 200);
      current = await poll.json();
    }
    assert.equal(current.status, 'done', current.error || 'job did not finish in time');
    assert.equal(current.progress, 100);
    assert.match(current.filename, /\.mp3$/i);

    // 4. Download and inspect the produced file
    const fileRes = await fetch(`${base}/api/jobs/${job.id}/file`);
    assert.equal(fileRes.status, 200);
    assert.match(fileRes.headers.get('content-type') || '', /audio\/mpeg|octet-stream/);
    const buffer = Buffer.from(await fileRes.arrayBuffer());
    assert.ok(buffer.length > 50_000, `expected a real MP3, got ${buffer.length} bytes`);

    const downloaded = path.join(dir, 'downloaded.mp3');
    await fs.writeFile(downloaded, buffer);

    const meta = await probe(downloaded);
    const stream = meta.streams?.[0];
    assert.equal(stream.codec_name, 'mp3');
    assert.equal(Number(stream.sample_rate), 44100);
    assert.equal(Number(stream.channels), 2);
    const bitrate = Number(stream.bit_rate);
    assert.ok(
      bitrate >= 300_000 && bitrate <= 340_000,
      `expected ~320000 bps, got ${bitrate}`,
    );
    assert.match(meta.format.format_name, /mp3/);
    assert.ok(Number(meta.format.duration) > 0);
  },
);
