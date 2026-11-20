/** Locating the yt-dlp / ffmpeg binaries on this machine. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';

function exists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Absolute path if it exists locally, otherwise the bare command name (PATH lookup). */
function resolveTool(envValue, localNames, command) {
  if (envValue) return envValue;
  for (const name of localNames) {
    const candidate = path.join(projectRoot, 'bin', name);
    if (exists(candidate)) return candidate;
  }
  return command;
}

export const ytdlpBinary = resolveTool(
  process.env.YTDLP_PATH,
  isWindows ? ['yt-dlp.exe', 'yt-dlp'] : ['yt-dlp'],
  'yt-dlp',
);

export const ffmpegBinary = resolveTool(
  process.env.FFMPEG_PATH,
  isWindows ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'],
  'ffmpeg',
);

export const ffprobeBinary = resolveTool(
  process.env.FFPROBE_PATH,
  isWindows ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe'],
  'ffprobe',
);

/**
 * Directory passed to yt-dlp's --ffmpeg-location. yt-dlp accepts a folder that
 * contains ffmpeg/ffprobe, which is what we have under bin/.
 */
export function ffmpegLocation() {
  if (process.env.FFMPEG_LOCATION) return process.env.FFMPEG_LOCATION;
  if (path.isAbsolute(ffmpegBinary)) return path.dirname(ffmpegBinary);
  return undefined;
}
