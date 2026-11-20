/** Thin wrapper around the yt-dlp CLI. */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ytdlpBinary, ffmpegLocation } from './binaries.js';
import { bestThumbnail } from './format.js';

export class YtdlpError extends Error {
  constructor(message, { stderr = '', code = null } = {}) {
    super(message);
    this.name = 'YtdlpError';
    this.stderr = stderr;
    this.code = code;
  }
}

/**
 * Friendly message for the most common yt-dlp failures.
 * Anything unknown is reduced to the last interesting line of stderr.
 */
export function friendlyYtdlpError(stderr = '') {
  const text = String(stderr);
  if (/Sign in to confirm|not a bot|confirm you're not a bot/i.test(text)) {
    return 'YouTube asked for a sign-in check (bot protection). Retry in a moment, or update yt-dlp on the server.';
  }
  if (/Private video/i.test(text)) return 'This video is private.';
  if (/Video unavailable/i.test(text)) return 'This video is unavailable.';
  if (/age.?restricted|confirm your age/i.test(text)) {
    return 'This video is age-restricted, so YouTube refuses to serve it without cookies.';
  }
  if (/members-only|Join this channel/i.test(text)) return 'This video is members-only.';
  if (/This live event will begin|Premieres in/i.test(text)) {
    return 'This is an upcoming premiere or live stream, not a finished video.';
  }
  if (/Unsupported URL|is not a valid URL/i.test(text)) return 'That does not look like a YouTube video link.';
  if (/Requested format is not available/i.test(text)) return 'No audio stream is available for this video.';
  if (/ENOENT|not recognized as an internal/i.test(text)) {
    return 'yt-dlp is not installed on the server.';
  }
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('WARNING:'));
  const last = lines.at(-1) || 'yt-dlp failed for an unknown reason.';
  return last.replace(/^ERROR:\s*/i, '').slice(0, 400);
}

/**
 * Run yt-dlp, streaming output lines to onLine.
 * Resolves with { stdout, stderr, code } — rejects on a non-zero exit.
 */
export function runYtdlp(args, { onLine, onChild, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(ytdlpBinary, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      });
    } catch (err) {
      reject(new YtdlpError(`Could not start yt-dlp: ${err.message}`));
      return;
    }

    onChild?.(child);

    let stdout = '';
    let stderr = '';
    let buffer = '';
    let timer = null;

    const feed = (chunk, isErr) => {
      const text = chunk.toString('utf8');
      if (isErr) stderr += text;
      else stdout += text;
      if (!onLine) return;
      buffer += text;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) onLine(line, isErr);
    };

    child.stdout.on('data', (chunk) => feed(chunk, false));
    child.stderr.on('data', (chunk) => feed(chunk, true));

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new YtdlpError('yt-dlp timed out.'));
      }, timeoutMs);
    }

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(
        new YtdlpError(
          err.code === 'ENOENT'
            ? 'yt-dlp is not installed (expected bin/yt-dlp.exe or PATH).'
            : `Could not start yt-dlp: ${err.message}`,
        ),
      );
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (buffer.trim() && onLine) onLine(buffer, false);
      if (code === 0) {
        resolve({ stdout, stderr, code });
      } else {
        reject(
          new YtdlpError(friendlyYtdlpError(stderr || stdout), {
            stderr: stderr || stdout,
            code,
          }),
        );
      }
    });
  });
}

/** Video metadata without downloading anything. */
export async function getInfo(url, { timeoutMs = 45_000 } = {}) {
  const { stdout } = await runYtdlp(
    [
      '--dump-single-json',
      '--skip-download',
      '--no-playlist',
      '--no-warnings',
      '--socket-timeout',
      '20',
      url,
    ],
    { timeoutMs },
  );

  let info;
  try {
    info = JSON.parse(stdout);
  } catch {
    throw new YtdlpError('Could not read the video metadata returned by yt-dlp.');
  }

  if (info._type === 'playlist' || (info.entries && !info.id)) {
    throw new YtdlpError('That link is a playlist. Paste a single video link instead.');
  }

  return {
    id: info.id,
    title: info.title || 'Untitled',
    duration: Math.round(Number(info.duration) || 0),
    uploader: info.uploader || info.channel || '',
    thumbnail: bestThumbnail(info),
    webpageUrl: info.webpage_url || url,
    isLive: Boolean(info.is_live),
  };
}

/**
 * Download the best audio stream and convert it to CBR MP3.
 * Returns the absolute path of the produced .mp3 file.
 */
export async function downloadAudio({
  url,
  quality,
  outDir,
  onProgress,
  onStage,
  onChild,
  signal,
}) {
  await fs.mkdir(outDir, { recursive: true });

  const ffLocation = ffmpegLocation();
  const args = [
    '--no-playlist',
    '--newline',
    '--no-warnings',
    '--no-colors',
    '--socket-timeout',
    '30',
    '--retries',
    '3',
    '--fragment-retries',
    '5',
    ...(ffLocation ? ['--ffmpeg-location', ffLocation] : []),
    '-f',
    'bestaudio/best',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    `${quality}K`,
    '--embed-metadata',
    '--embed-thumbnail',
    '--convert-thumbnails',
    'jpg',
    '--postprocessor-args',
    'ffmpeg:-ar 44100',
    '--progress-template',
    'download:@@PROGRESS@@%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '-o',
    path.join(outDir, '%(title)s [%(id)s].%(ext)s'),
    '--',
    url,
  ];

  const progressRe = /@@PROGRESS@@\s*([\d.]+)%\|([^|]*)\|(.*)$/;

  const onLine = (line) => {
    const match = line.match(progressRe);
    if (match) {
      onProgress?.({
        percent: Math.max(0, Math.min(100, Number(match[1]))),
        speed: match[2].trim(),
        eta: match[3].trim(),
      });
      onStage?.('downloading');
      return;
    }
    if (/^\[(ExtractAudio|Metadata|EmbedThumbnail|ThumbnailsConvertor|Fixup)/.test(line)) {
      onStage?.('converting');
    } else if (/^\[download\] Destination|^\[youtube\]|^\[info\]/.test(line)) {
      onStage?.('starting');
    }
  };

  await runYtdlp(args, {
    onLine,
    onChild,
    timeoutMs: 30 * 60_000,
  });

  if (signal?.aborted) throw new YtdlpError('Cancelled.');

  const entries = await fs.readdir(outDir);
  const mp3 = entries.find((name) => name.toLowerCase().endsWith('.mp3'));
  if (!mp3) throw new YtdlpError('Conversion finished but no MP3 file was produced.');

  const file = path.join(outDir, mp3);
  onProgress?.({ percent: 100, speed: '', eta: '' });
  onStage?.('done');
  return { file, filename: mp3 };
}
