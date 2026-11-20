/** YouTube URL parsing / normalisation. */

const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
]);

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Extract the 11 character video id from anything that looks like a YouTube link.
 * Returns null when the input is not a supported, single-video YouTube URL.
 */
export function extractVideoId(input) {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw) return null;
  if (ID_RE.test(raw)) return raw;

  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;

  let id = null;
  if (url.hostname.toLowerCase() === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (url.pathname === '/watch') {
    id = url.searchParams.get('v');
  } else {
    const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (match) id = match[1];
  }

  return id && ID_RE.test(id) ? id : null;
}

/** Canonical watch URL for a given video id. */
export function watchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/**
 * Normalise any accepted YouTube link to https://www.youtube.com/watch?v=ID.
 * Returns null if the input is not usable (playlist-only links included).
 */
export function normalizeYoutubeUrl(input) {
  const id = extractVideoId(input);
  return id ? watchUrl(id) : null;
}
