FROM node:22-bookworm-slim

ARG YTDLP_VERSION=latest

# ffmpeg/ffprobe for the MP3 conversion, ca-certificates for yt-dlp downloads.
# yt-dlp is the self-contained Linux binary; the nightly maintenance job rebuilds
# this image with YTDLP_VERSION=<latest tag>.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

RUN if [ "$YTDLP_VERSION" = "latest" ]; then \
        URL="https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"; \
    else \
        URL="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_linux"; \
    fi \
    && curl -fsSL "$URL" -o /usr/local/bin/yt-dlp \
    && chmod +x /usr/local/bin/yt-dlp \
    && yt-dlp --version

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src
COPY web ./web

RUN mkdir -p /data/downloads

ENV NODE_ENV=production \
    PORT=6680 \
    DOWNLOAD_DIR=/data/downloads \
    MAX_CONCURRENT=2

EXPOSE 6680

HEALTHCHECK --interval=60s --timeout=10s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||6680)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
