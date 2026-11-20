/** HTTP server: static UI + tiny JSON API. */

import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { projectRoot, ytdlpBinary, ffmpegBinary } from './binaries.js';
import { normalizeYoutubeUrl, extractVideoId } from './urls.js';
import { JobManager, ALLOWED_QUALITIES, DEFAULT_QUALITY } from './jobs.js';
import { getInfo } from './ytdlp.js';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

/** Normalise BASE_PATH: "", "/", "mp3", "/mp3/" -> "" or "/mp3". */
export function normalizeBasePath(value) {
  const trimmed = String(value || '').trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

export function createApp({
  downloadDir = process.env.DOWNLOAD_DIR || path.join(projectRoot, 'downloads'),
  basePath = process.env.BASE_PATH || '',
  webDir = path.join(projectRoot, 'web'),
  maintenanceFile =
    process.env.MAINTENANCE_FILE || path.join(downloadDir, '..', 'maintenance.json'),
} = {}) {
  const base = normalizeBasePath(basePath);
  const manager = new JobManager({ downloadDir });
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '64kb' }));

  // ---------------------------------------------------------------- helpers
  const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  /**
   * Result of the nightly maintenance run (written by scripts/nightly-maintenance.sh).
   * Missing/unreadable file means the job has never run.
   */
  async function readMaintenance() {
    try {
      const raw = await fs.readFile(maintenanceFile, 'utf8');
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object') throw new Error('invalid status file');
      return { status: 'never', ...data };
    } catch {
      return { status: 'never', checkedAt: null };
    }
  }

  let versionCache = { at: 0, data: null };
  async function binariesReport() {
    if (Date.now() - versionCache.at < 60_000 && versionCache.data) return versionCache.data;
    const read = async (bin, args) => {
      try {
        const { stdout, stderr } = await execFileAsync(bin, args, {
          timeout: 10_000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
        });
        return (stdout || stderr).split(/\r?\n/)[0].trim();
      } catch {
        return null;
      }
    };
    const [ytdlp, ffmpeg] = await Promise.all([
      read(ytdlpBinary, ['--version']),
      read(ffmpegBinary, ['-version']),
    ]);
    const data = {
      ok: Boolean(ytdlp && ffmpeg),
      ytdlp,
      ffmpeg: ffmpeg ? ffmpeg.replace(/^ffmpeg version\s*/i, '').split(' Copyright')[0].trim() : null,
      basePath: base || '/',
    };
    versionCache = { at: Date.now(), data };
    return data;
  }

  const infoCache = new Map();
  async function cachedInfo(url) {
    const id = extractVideoId(url);
    const hit = infoCache.get(id);
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data;
    if (infoCache.size > 100) infoCache.delete(infoCache.keys().next().value);
    const data = await getInfo(url);
    infoCache.set(id, { at: Date.now(), data });
    return data;
  }

  // ------------------------------------------------------------------ routes
  const api = express.Router();

  api.get(
    '/health',
    asyncRoute(async (_req, res) => {
      const report = await binariesReport();
      const maintenance = await readMaintenance();
      res.status(report.ok ? 200 : 503).json({
        ...report,
        maintenance: {
          status: maintenance.status,
          checkedAt: maintenance.checkedAt || null,
          action: maintenance.action || null,
        },
      });
    }),
  );

  api.get(
    '/maintenance',
    asyncRoute(async (_req, res) => {
      res.set('cache-control', 'no-store');
      res.json(await readMaintenance());
    }),
  );

  api.post(
    '/info',
    asyncRoute(async (req, res) => {
      const url = normalizeYoutubeUrl(req.body?.url);
      if (!url) {
        return res.status(400).json({
          error: 'Paste a single YouTube video link (youtube.com/watch, youtu.be, shorts).',
        });
      }
      const info = await cachedInfo(url);
      res.json(info);
    }),
  );

  api.post(
    '/convert',
    asyncRoute(async (req, res) => {
      const url = normalizeYoutubeUrl(req.body?.url);
      if (!url) {
        return res.status(400).json({
          error: 'Paste a single YouTube video link (youtube.com/watch, youtu.be, shorts).',
        });
      }
      const quality = String(req.body?.quality ?? DEFAULT_QUALITY);
      if (!ALLOWED_QUALITIES.has(quality)) {
        return res.status(400).json({ error: 'Quality must be one of 320, 256, 192, 128.' });
      }
      const meta = req.body?.meta && typeof req.body.meta === 'object' ? req.body.meta : {};
      const job = manager.create({
        url,
        quality,
        title: typeof meta.title === 'string' ? meta.title.slice(0, 300) : null,
        thumbnail: typeof meta.thumbnail === 'string' ? meta.thumbnail.slice(0, 1000) : null,
        duration: Number(meta.duration) || 0,
        uploader: typeof meta.uploader === 'string' ? meta.uploader.slice(0, 200) : null,
      });
      res.status(202).json(job);
    }),
  );

  api.get('/jobs', (_req, res) => {
    res.json({ jobs: manager.list(30) });
  });

  api.get('/jobs/:id', (req, res) => {
    const job = manager.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found (it may have expired).' });
    res.json(manager.publicView(job));
  });

  api.get('/jobs/:id/file', (req, res) => {
    const job = manager.get(req.params.id);
    if (!job || job.status !== 'done' || !job.file) {
      return res.status(404).json({ error: 'File is not ready or has expired.' });
    }
    res.download(job.file, job.filename, (err) => {
      if (err && !res.headersSent) res.status(500).end();
    });
  });

  api.delete(
    '/jobs/:id',
    asyncRoute(async (req, res) => {
      const removed = await manager.remove(req.params.id);
      res.status(removed ? 204 : 404).end();
    }),
  );

  app.use(`${base}/api`, api);

  // ------------------------------------------------------------- static site
  app.use(base || '/', express.static(webDir, { index: 'index.html', maxAge: 0, etag: true }));

  if (base) {
    app.get(base, (_req, res) => res.redirect(301, `${base}/`));
  }

  app.use((req, res) => {
    if (req.path.startsWith(`${base}/api`)) {
      return res.status(404).json({ error: 'Not found.' });
    }
    res.status(404).send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    let status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (err?.name === 'YtdlpError') status = 422;
    const message = err?.message || 'Unexpected server error.';
    if (status >= 500) console.error('[error]', err);
    res.status(status).json({ error: message });
  });

  app.locals.manager = manager;
  return app;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
})();

if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const downloadDir = process.env.DOWNLOAD_DIR || path.join(projectRoot, 'downloads');
  await fs.mkdir(downloadDir, { recursive: true });
  const app = createApp({ downloadDir });
  const server = app.listen(port, process.env.HOST || '0.0.0.0', () => {
    const base = normalizeBasePath(process.env.BASE_PATH);
    console.log(`YT → MP3 listening on http://localhost:${port}${base || '/'}`);
    console.log(`Downloads: ${downloadDir}`);
  });

  const shutdown = () => {
    app.locals.manager.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
