/** Build the small Vercel launcher page into dist/. */

import fs from 'node:fs';

fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist', { recursive: true });
fs.copyFileSync('vercel/index.html', 'dist/index.html');
console.log('Built dist/index.html');
