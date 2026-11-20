import test from 'node:test';
import assert from 'node:assert/strict';

import { extractVideoId, normalizeYoutubeUrl, watchUrl } from '../src/urls.js';
import { sanitizeFilename, formatDuration, bestThumbnail } from '../src/format.js';
import { friendlyYtdlpError } from '../src/ytdlp.js';
import { normalizeBasePath } from '../src/server.js';
import { ALLOWED_QUALITIES, DEFAULT_QUALITY } from '../src/jobs.js';

test('extractVideoId accepts every common YouTube link shape', () => {
  const cases = [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['  dQw4w9WgXcQ  ', 'dQw4w9WgXcQ'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(extractVideoId(input), expected, input);
  }
});

test('extractVideoId rejects playlists, other sites and junk', () => {
  const bad = [
    '',
    '   ',
    'hello world',
    'https://www.youtube.com/playlist?list=PL1234567890',
    'https://www.youtube.com/@SomeChannel',
    'https://vimeo.com/123456',
    'https://notyoutube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=short',
    'javascript:alert(1)',
    'file:///C:/video.mp4',
  ];
  for (const input of bad) assert.equal(extractVideoId(input), null, input);
});

test('normalizeYoutubeUrl produces a canonical watch URL', () => {
  assert.equal(
    normalizeYoutubeUrl('youtu.be/dQw4w9WgXcQ?t=1'),
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  );
  assert.equal(normalizeYoutubeUrl('garbage'), null);
  assert.equal(watchUrl('abcDEF12345'), 'https://www.youtube.com/watch?v=abcDEF12345');
});

test('sanitizeFilename removes characters Windows rejects', () => {
  assert.equal(sanitizeFilename('Bad: name/with\\slashes?*'), 'Bad name with slashes');
  assert.equal(sanitizeFilename('  ..hidden  '), 'hidden');
  assert.equal(sanitizeFilename(''), 'audio');
  assert.equal(sanitizeFilename(null), 'audio');
  const long = sanitizeFilename('a'.repeat(400));
  assert.equal(long.length, 150);
});

test('formatDuration formats seconds', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(9.6), '0:10');
  assert.equal(formatDuration(75), '1:15');
  assert.equal(formatDuration(3725), '1:02:05');
  assert.equal(formatDuration('nope'), '0:00');
});

test('bestThumbnail prefers the largest image', () => {
  assert.equal(
    bestThumbnail({
      thumbnails: [
        { url: 'small.jpg', width: 120 },
        { url: 'large.jpg', width: 1280 },
      ],
    }),
    'large.jpg',
  );
  assert.equal(bestThumbnail({ thumbnail: 'only.jpg' }), 'only.jpg');
  assert.equal(bestThumbnail(null), null);
});

test('friendlyYtdlpError maps bot protection and common failures', () => {
  assert.match(friendlyYtdlpError('ERROR: Sign in to confirm you are not a bot'), /bot protection/i);
  assert.match(friendlyYtdlpError('ERROR: Video unavailable'), /unavailable/i);
  assert.match(friendlyYtdlpError('ERROR: Private video'), /private/i);
  assert.match(friendlyYtdlpError('ERROR: something odd happened'), /something odd happened/);
});

test('base path normalisation', () => {
  assert.equal(normalizeBasePath(''), '');
  assert.equal(normalizeBasePath('/'), '');
  assert.equal(normalizeBasePath('mp3'), '/mp3');
  assert.equal(normalizeBasePath('/mp3/'), '/mp3');
});

test('quality options are the expected four', () => {
  assert.equal(DEFAULT_QUALITY, '320');
  assert.deepEqual([...ALLOWED_QUALITIES].sort(), ['128', '192', '256', '320']);
});
