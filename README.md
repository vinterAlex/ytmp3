# ytmp3 — personal YouTube → MP3 converter

A tiny self-hosted web app: paste any YouTube link, get a **320 kbps MP3** with cover art
and metadata. No ads, no captcha, no "download server 7 of 9". Built for personal use on
a home server, reached over Tailscale.

![status](https://img.shields.io/badge/tests-unit%20%2B%20server%20%2B%20e2e-43d17c)

- **Local UI:** <http://localhost:8080>
- **On the tailnet:** <http://nas.tailda8510.ts.net:6681/>
- **Homepage card:** *Media → ytmp3* on <http://homepage.tailscale>
- **Vercel launcher:** <https://ytmp3-vinter-alexs-projects.vercel.app/>

---

## Why 320 kbps is a (harmless) lie

YouTube's best audio track is usually **Opus ~128–160 kbps** (or AAC ~128 kbps). The app
re-encodes it to CBR **320 kbps MP3** because that is what was asked for, but it cannot add
quality that is not in the source — it only makes files about 2× larger.

The quality dropdown also offers **256 / 192 / 128 kbps**. For most music, **192 kbps** is
audibly identical to the 320 kbps file and downloads faster. Files are always 44.1 kHz stereo.

---

## Stack

| Part | What |
|---|---|
| Server | Node.js 22, Express, no build step |
| Download | [yt-dlp](https://github.com/yt-dlp/yt-dlp) (latest release) |
| Encode | ffmpeg → libmp3lame, `-b:a 320k`, `-ar 44100`, metadata + cover art |
| UI | vanilla HTML/CSS/JS, mobile friendly, installable (web manifest) |
| Jobs | in-memory queue, max 2 at once, files auto-deleted after 6 h |
| Deploy | Docker on the NAS, port 6681 |

Everything is in `src/` (~600 lines), `web/` and `tests/`.

---

## Run it locally (Windows)

```powershell
npm install
npm run setup     # downloads yt-dlp, copies ffmpeg/ffprobe into bin/
npm start         # http://localhost:8080
```

`npm run setup` uses the `ffmpeg-static` / `ffprobe-static` dev dependencies, so no system
ffmpeg is required. On Linux/macOS you can instead install `yt-dlp` and `ffmpeg` normally —
the server finds them on `PATH` (or set `YTDLP_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH`).

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `DOWNLOAD_DIR` | `./downloads` | Where MP3s are written |
| `BASE_PATH` | *(empty)* | Mount the app under `/mp3`, etc. |
| `MAX_CONCURRENT` | `2` | Parallel conversions |
| `JOB_TTL_MS` | `21600000` | Keep finished files for 6 h |
| `YTDLP_PATH` / `FFMPEG_PATH` / `FFPROBE_PATH` | auto | Override binary paths |

---

## Tests

All tests live in [`tests/`](tests) and use the built-in `node:test` runner:

```bash
npm test                 # unit + HTTP server tests (fast, no network)
npm run test:integration # real YouTube download + real ffprobe verification
npm run test:all         # everything
```

What is covered:

| File | Checks |
|---|---|
| `tests/unit.test.js` | every YouTube URL shape (watch, youtu.be, shorts, live, embed, music), rejection of playlists/other sites, filename sanitising, duration formatting, yt-dlp error messages, quality list |
| `tests/server.test.js` | `/api/health`, invalid URL/quality → 400, unknown job → 404, static UI, `BASE_PATH` mounting and redirect |
| `tests/integration.test.js` | **end-to-end**: metadata lookup → job → download → `ffprobe` confirms `codec=mp3`, `44100 Hz`, stereo, **~320000 bps** |

Local run on Windows 11 / Node 22:

```
# npm test
# tests 15 / pass 15 / fail 0   (9 unit + 6 server)

# npm run test:integration
ok 1 - converts a real YouTube video to a 320 kbps MP3 through the API
# pass 1 / fail 0

# npm run test:all
# tests 16 / pass 16 / fail 0
```

The integration test uses ["Me at the zoo"](https://www.youtube.com/watch?v=jNQXAC9IVRw)
(19 s, public). Override with `TEST_URL=https://youtu.be/...`.

---

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | yt-dlp + ffmpeg versions |
| `POST` | `/api/info` | `{url}` → title, thumbnail, duration, channel |
| `POST` | `/api/convert` | `{url, quality, meta?}` → `202` + job |
| `GET` | `/api/jobs/:id` | job status / progress |
| `GET` | `/api/jobs/:id/file` | download the MP3 |
| `DELETE` | `/api/jobs/:id` | cancel and delete |

Only single-video links are accepted: `youtube.com/watch?v=…`, `youtu.be/…`,
`/shorts/…`, `/live/…`, `/embed/…`, `music.youtube.com`. Playlist links are rejected on
purpose (`--no-playlist`).

---

## Deploy on the NAS (Docker)

The NAS runs the same code in a container (Dockerfile + compose are in this repo):

```bash
# from the repo directory
scp Dockerfile docker-compose.yml package.json package-lock.json nas:/home/vinteralex24/docker/ytmp3/
scp -r src web nas:/home/vinteralex24/docker/ytmp3/
ssh nas 'cd /home/vinteralex24/docker/ytmp3 && docker compose up -d --build'
```

Then open <http://nas.tailda8510.ts.net:6681/> (or `http://100.125.75.43:6681/` on the LAN).

The Homepage card (`Media → ytmp3`) points at `http://100.125.75.43:6681/` and uses the
same address as its `siteMonitor`, so the status dot works without any Nginx Proxy Manager
changes. Host port **6681** was chosen because 6680 is already the lottery app on the NAS.

### Updating yt-dlp

YouTube changes its player constantly; yt-dlp is the thing that breaks first. Rebuild the
image (the Dockerfile always pulls the latest release):

```bash
cd /home/vinteralex24/docker/ytmp3 && docker compose build --pull && docker compose up -d
```

Local install: run `npm run setup -Update` (PowerShell) or download a newer `bin/yt-dlp.exe`.

If YouTube answers *"Sign in to confirm you're not a bot"* even after an update, that IP is
being challenged. It usually clears in a few hours on a residential connection; on cloud
hosts it never does — which is exactly why this app runs at home.

---

## Vercel

Live at <https://ytmp3-vinter-alexs-projects.vercel.app/>. `vercel.json` builds the small
**launcher page** in `vercel/index.html`, which links to the NAS converter.

Why not the full app? Two hard limits:

1. Serverless functions cannot run the `yt-dlp` binary + `ffmpeg` for an arbitrary video
   within the size/time limits.
2. YouTube blocks most datacenter IP ranges, so downloads started from Vercel fail with
   bot-protection errors.

So the honest setup is: **Vercel = bookmark page, NAS = converter**. The launcher accepts
`?host=https://…` to point somewhere else.

This deployment was created from the built page, not from the Git repo: Vercel's GitHub
app on this account cannot see the private `ytmp3` repository. To make every push deploy
automatically, open the project on vercel.com → *Settings → Git* and connect
`vinterAlex/ytmp3` (or make the repo public and re-import it).

```bash
npx vercel --prod      # from this repo
```

---

## Notes & limits

- Personal use only. Downloading YouTube content can violate YouTube's Terms of Service
  and local copyright rules; only keep content you have the rights to.
- No accounts, no database, no analytics. Files live in `DOWNLOADS/` for 6 hours.
- Cancelling a job kills the child process and deletes its folder.
- The MP3 is streamed to the browser; nothing is uploaded anywhere.
- The UI supports installing to the home screen (manifest + icon).
