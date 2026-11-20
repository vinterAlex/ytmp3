/** In-memory job queue for conversions. Files live in DOWNLOAD_DIR/<jobId>/. */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { downloadAudio, getInfo } from './ytdlp.js';

export const DEFAULT_QUALITY = '320';
export const ALLOWED_QUALITIES = new Set(['320', '256', '192', '128']);

export class JobManager {
  constructor({
    downloadDir,
    maxConcurrent = Number(process.env.MAX_CONCURRENT || 2),
    ttlMs = Number(process.env.JOB_TTL_MS || 6 * 60 * 60 * 1000),
    runner = downloadAudio,
    infoGetter = getInfo,
  }) {
    this.downloadDir = downloadDir;
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.ttlMs = ttlMs;
    this.runner = runner;
    this.infoGetter = infoGetter;
    this.jobs = new Map();
    this.queue = [];
    this.active = 0;

    this.cleanupTimer = setInterval(() => this.cleanup().catch(() => {}), 10 * 60_000);
    this.cleanupTimer.unref?.();
  }

  create({ url, quality, title = null, thumbnail = null, duration = 0, uploader = null }) {
    const job = {
      id: randomUUID(),
      url,
      quality,
      status: 'queued',
      stage: 'queued',
      progress: 0,
      speed: '',
      eta: '',
      title,
      thumbnail,
      duration,
      uploader,
      filename: null,
      file: null,
      error: null,
      child: null,
      createdAt: Date.now(),
      startedAt: null,
      completedAt: null,
    };
    this.jobs.set(job.id, job);
    this.queue.push(job);
    this.pump();
    return this.publicView(job);
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  /** Public JSON — never leaks server-side file paths. */
  publicView(job) {
    if (!job) return null;
    return {
      id: job.id,
      url: job.url,
      quality: job.quality,
      status: job.status,
      stage: job.stage,
      progress: Math.round(job.progress),
      speed: job.speed,
      eta: job.eta,
      title: job.title,
      thumbnail: job.thumbnail,
      duration: job.duration,
      uploader: job.uploader,
      filename: job.filename,
      error: job.error,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
    };
  }

  list(limit = 20) {
    return [...this.jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((job) => this.publicView(job));
  }

  pump() {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const job = this.queue.shift();
      if (!job || job.status !== 'queued') continue;
      this.active += 1;
      this.run(job)
        .catch(() => {})
        .finally(() => {
          this.active -= 1;
          this.pump();
        });
    }
  }

  async run(job) {
    job.status = 'running';
    job.stage = 'starting';
    job.startedAt = Date.now();
    const outDir = path.join(this.downloadDir, job.id);

    try {
      const result = await this.runner({
        url: job.url,
        quality: job.quality,
        outDir,
        onProgress: (p) => {
          job.progress = p.percent;
          job.speed = p.speed || '';
          job.eta = p.eta || '';
        },
        onStage: (stage) => {
          job.stage = stage;
        },
        onChild: (child) => {
          job.child = child;
        },
      });

      if (job.status === 'cancelled') return;

      job.file = result.file;
      job.filename = result.filename;
      job.progress = 100;
      job.stage = 'done';
      job.status = 'done';
      job.completedAt = Date.now();

      // A title from yt-dlp is more reliable than the one supplied by the client.
      if (!job.title) {
        try {
          const info = await this.infoGetter(job.url);
          job.title = info.title;
          job.thumbnail = job.thumbnail || info.thumbnail;
          job.duration = job.duration || info.duration;
          job.uploader = job.uploader || info.uploader;
        } catch {
          /* metadata is cosmetic only */
        }
      }
    } catch (err) {
      if (job.status === 'cancelled') return;
      job.status = 'error';
      job.stage = 'error';
      job.error = err?.message || 'Conversion failed.';
      job.completedAt = Date.now();
      await fs.rm(outDir, { recursive: true, force: true }).catch(() => {});
    } finally {
      job.child = null;
    }
  }

  /** Cancel a queued or running job and delete its files. */
  async remove(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.status = 'cancelled';
    try {
      job.child?.kill('SIGKILL');
    } catch {
      /* already gone */
    }
    this.queue = this.queue.filter((queued) => queued.id !== id);
    await fs.rm(path.join(this.downloadDir, job.id), { recursive: true, force: true }).catch(() => {});
    this.jobs.delete(id);
    return true;
  }

  /** Delete finished jobs older than the TTL (and any files they own). */
  async cleanup() {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      const finished = job.status === 'done' || job.status === 'error' || job.status === 'cancelled';
      const stamp = job.completedAt || job.createdAt;
      if (finished && now - stamp > this.ttlMs) {
        await fs.rm(path.join(this.downloadDir, job.id), { recursive: true, force: true }).catch(() => {});
        this.jobs.delete(id);
      }
    }
  }

  stop() {
    clearInterval(this.cleanupTimer);
  }
}
