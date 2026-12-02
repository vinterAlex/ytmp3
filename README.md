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
# tests 16 / pass 16 / fail 0   (9 unit + 7 server)

# npm run test:integration
ok 1 - converts a real YouTube video to a 320 kbps MP3 through the API
# pass 1 / fail 0

# npm run test:all
# tests 17 / pass 17 / fail 0
```

The integration test uses ["Me at the zoo"](https://www.youtube.com/watch?v=jNQXAC9IVRw)
(19 s, public). Override with `TEST_URL=https://youtu.be/...`.

---

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | yt-dlp + ffmpeg versions, last maintenance summary |
| `GET` | `/api/maintenance` | last nightly check (`ok` / `degraded` / `failed`) |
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

YouTube changes its player constantly; yt-dlp is the thing that breaks first. This is
handled automatically every morning (see below), but a manual rebuild always works:

```bash
cd /home/vinteralex24/docker/ytmp3 && docker compose build --pull && docker compose up -d
```

Local install: run `npm run setup -Update` (PowerShell) or download a newer `bin/yt-dlp.exe`.

If YouTube answers *"Sign in to confirm you're not a bot"* even after an update, that IP is
being challenged. It usually clears in a few hours on a residential connection; on cloud
hosts it never does — which is exactly why this app runs at home.

---

## Automatic morning repair (systemd timer)

Every day at **06:00 Europe/Bucharest** (± 5 min jitter) the NAS runs
`scripts/nightly-maintenance.sh` through `ytmp3-maintenance.timer`:

1. makes sure the container is healthy (starts it if it is not);
2. converts a real 19-second YouTube video at 320 kbps and checks that a real MP3 came back;
3. compares the installed yt-dlp with the latest GitHub release;
4. if a newer release exists — or the self-test failed — rebuilds the image with that exact
   yt-dlp tag, restarts it, and repeats the self-test;
5. if the rebuilt image fails the test, **rolls back** to the previous image and re-tests;
6. writes `data/maintenance.json` with `ok`, `degraded` (rollback worked) or `failed`, plus
   the versions and duration.

The last result is shown at the bottom of the converter page and served at
`/api/maintenance`, so there is no silent failure.

Install (already done on this NAS):

```bash
scp scripts/systemd/ytmp3-maintenance.service \
    scripts/systemd/ytmp3-maintenance.timer nas-ts:/tmp/
ssh nas-ts 'sudo cp /tmp/ytmp3-maintenance.* /etc/systemd/system/ \
  && sudo systemctl daemon-reload \
  && sudo systemctl enable --now ytmp3-maintenance.timer'
```

Useful commands:

```bash
systemctl list-timers ytmp3-maintenance.timer        # next run
sudo systemctl start ytmp3-maintenance.service       # run it now
journalctl -u ytmp3-maintenance.service -n 50 --no-pager
tail -n 50 /home/vinteralex24/docker/ytmp3/data/maintenance.log
curl -s http://127.0.0.1:6681/api/maintenance | jq
```

Why not n8n? n8n is great at scheduling HTTP calls, but this repair needs **Docker on the
host** (build a new image, restart it, roll it back). A systemd timer runs as root on the
NAS, needs no extra service, survives n8n being down, and logs to the journal. The script
also takes a lock, so a manual run cannot collide with the timer.

The rebuild is keyed on the yt-dlp release tag (`ARG YTDLP_VERSION` in the Dockerfile), not
just "latest", so the image really contains the version that was tested and the job can
tag the previous image for rollback.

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

This project is connected to the public `vinterAlex/ytmp3` repository, so every push to
`main` deploys automatically. The first deployment was built from the page directly because
Vercel's GitHub app originally could not see the private repository; that is fixed now.

Or deploy manually:

```bash
npx vercel --prod      # from this repo
```

The launcher page includes **Vercel Web Analytics** (page views). It also sends
`open_converter` and `copy_converter_url` events, but Vercel only displays custom events on
the Pro plan. It only measures visits to the Vercel page — the NAS converter itself is not
on Vercel and is not tracked by it.

---

## Notes & limits

- Personal use only. Downloading YouTube content can violate YouTube's Terms of Service
  and local copyright rules; only keep content you have the rights to.
- No accounts, no database. Files live in `DOWNLOADS/` for 6 hours. The NAS app has no
  analytics; only the static Vercel launcher page counts visits.
- Cancelling a job kills the child process and deletes its folder.
- The MP3 is streamed to the browser; nothing is uploaded anywhere.
- The UI supports installing to the home screen (manifest + icon).
