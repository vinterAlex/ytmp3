/** Small formatting helpers shared by the API and the tests. */

/** Make a string safe for a Windows/Unix file name. */
export function sanitizeFilename(name, fallback = 'audio') {
  if (typeof name !== 'string') return fallback;
  let out = name
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (out.length > 150) out = out.slice(0, 150).trim();
  return out || fallback;
}

/** Seconds -> "m:ss" or "h:mm:ss". */
export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

/** Pick the nicest available thumbnail from a yt-dlp info dict. */
export function bestThumbnail(info) {
  const list = Array.isArray(info?.thumbnails) ? info.thumbnails : [];
  const sorted = [...list].sort((a, b) => (b.width || 0) - (a.width || 0));
  return sorted[0]?.url || info?.thumbnail || null;
}
