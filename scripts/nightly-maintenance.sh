#!/usr/bin/env bash
#
# Nightly self-repair for the ytmp3 container.
#
#   1. make sure the container is healthy
#   2. run a real end-to-end conversion of a 19 second video (320 kbps)
#   3. if a newer yt-dlp release exists, rebuild the image with that exact release
#   4. after any rebuild, repeat the self-test; on failure, roll the previous image back
#   5. write /data/maintenance.json (shown in the UI and on the Homepage card)
#
# Installed as a systemd timer (ytmp3-maintenance.timer, 06:00 daily).
# Run manually with:  sudo systemctl start ytmp3-maintenance.service
#
set -uo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

COMPOSE_DIR="${COMPOSE_DIR:-/home/vinteralex24/docker/ytmp3}"
CONTAINER="${CONTAINER:-ytmp3}"
BASE_URL="${BASE_URL:-http://127.0.0.1:6681}"
DATA_DIR="${DATA_DIR:-$COMPOSE_DIR/data}"
STATUS_FILE="$DATA_DIR/maintenance.json"
LOG_FILE="$DATA_DIR/maintenance.log"
TEST_URL="${TEST_URL:-https://www.youtube.com/watch?v=jNQXAC9IVRw}"
QUALITY="${QUALITY:-320}"
IMAGE="ytmp3:latest"
PREVIOUS_IMAGE="ytmp3:previous"
SELFTEST_TIMEOUT_SECONDS="${SELFTEST_TIMEOUT_SECONDS:-180}"

START_TS=$(date +%s)
INSTALLED=""
LATEST=""
SELFTEST="failed"
SELFTEST_ERROR=""

log() { printf '[%s] %s\n' "$(date -Is)" "$*"; }
log_to_file() { printf '[%s] %s\n' "$(date -Is)" "$*" >>"$LOG_FILE"; }

rotate_log() {
  local size
  size=$(stat -c%s "$LOG_FILE" 2>/dev/null || echo 0)
  if [ "$size" -gt 1048576 ]; then
    mv -f "$LOG_FILE" "$LOG_FILE.1"
  fi
}

write_status() {
  local status="$1" action="$2" error="${3:-}" duration
  duration=$(( $(date +%s) - START_TS ))
  jq -n \
    --arg status "$status" \
    --arg checkedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg ytdlp "$INSTALLED" \
    --arg latestYtdlp "$LATEST" \
    --arg action "$action" \
    --arg selftest "$SELFTEST" \
    --arg error "$error" \
    --argjson durationSec "$duration" \
    '{
      status: $status,
      checkedAt: $checkedAt,
      durationSec: $durationSec,
      ytdlp: (if $ytdlp == "" then null else $ytdlp end),
      latestYtdlp: (if $latestYtdlp == "" then null else $latestYtdlp end),
      action: $action,
      selftest: $selftest,
      error: (if $error == "" then null else $error end)
    }' >"$STATUS_FILE.tmp" && mv "$STATUS_FILE.tmp" "$STATUS_FILE"
  chmod 644 "$STATUS_FILE" 2>/dev/null || true
  log "status=$status action=$action error=${error:-none} file=$STATUS_FILE"
}

finish() { # finish <status> <action> [error]
  write_status "$1" "$2" "${3:-}"
  if [ "$1" = "failed" ]; then
    exit 1
  fi
  exit 0
}

api_up() {
  curl -fsS --max-time 5 "$BASE_URL/api/health" 2>/dev/null | jq -e '.ok == true' >/dev/null 2>&1
}

wait_healthy() { # wait_healthy <seconds>
  local deadline=$(( $(date +%s) + $1 ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    api_up && return 0
    sleep 3
  done
  return 1
}

container_ytdlp_version() {
  docker exec "$CONTAINER" yt-dlp --version 2>/dev/null | tr -d '\r\n'
}

latest_ytdlp_version() {
  curl -fsSL --max-time 20 https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest 2>/dev/null \
    | jq -r '.tag_name // empty'
}

delete_job() {
  curl -fsS --max-time 10 -X DELETE "$BASE_URL/api/jobs/$1" >/dev/null 2>&1 || true
}

# Full end-to-end test: queue a conversion, wait for the file, delete the job.
selftest() {
  local payload id job status bytes deadline
  SELFTEST_ERROR=""

  payload=$(curl -fsS --max-time 30 -X POST "$BASE_URL/api/convert" \
    -H 'content-type: application/json' \
    -d "{\"url\":\"$TEST_URL\",\"quality\":\"$QUALITY\"}") || {
    SELFTEST_ERROR="conversion API unreachable"
    return 1
  }

  id=$(printf '%s' "$payload" | jq -r '.id // empty')
  if [ -z "$id" ]; then
    SELFTEST_ERROR="conversion API returned no job id"
    return 1
  fi

  deadline=$(( $(date +%s) + SELFTEST_TIMEOUT_SECONDS ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    job=$(curl -fsS --max-time 10 "$BASE_URL/api/jobs/$id" 2>/dev/null) || {
      delete_job "$id"
      SELFTEST_ERROR="job polling failed"
      return 1
    }
    status=$(printf '%s' "$job" | jq -r '.status // empty')

    case "$status" in
      done)
        bytes=$(curl -fsS --max-time 60 -o /dev/null -w '%{size_download}' \
          "$BASE_URL/api/jobs/$id/file" 2>/dev/null || echo 0)
        delete_job "$id"
        if [[ "$bytes" =~ ^[0-9]+$ ]] && [ "$bytes" -gt 50000 ]; then
          log "self-test passed ($bytes byte MP3)"
          return 0
        fi
        SELFTEST_ERROR="MP3 too small or missing ($bytes bytes)"
        return 1
        ;;
      error)
        SELFTEST_ERROR=$(printf '%s' "$job" | jq -r '.error // "conversion failed"')
        delete_job "$id"
        return 1
        ;;
      cancelled)
        delete_job "$id"
        SELFTEST_ERROR="job was cancelled"
        return 1
        ;;
    esac
    sleep 2
  done

  delete_job "$id"
  SELFTEST_ERROR="timed out after ${SELFTEST_TIMEOUT_SECONDS}s"
  return 1
}

rebuild_and_verify() {
  log "tagging current image as $PREVIOUS_IMAGE"
  docker tag "$IMAGE" "$PREVIOUS_IMAGE" >/dev/null 2>&1 || true

  log "building image with YTDLP_VERSION=${LATEST:-latest} (log: $LOG_FILE)"
  if ! (cd "$COMPOSE_DIR" && YTDLP_VERSION="${LATEST:-latest}" docker compose build >>"$LOG_FILE" 2>&1); then
    log "docker compose build failed"
    return 1
  fi

  log "starting the rebuilt container"
  if ! (cd "$COMPOSE_DIR" && docker compose up -d --no-build >>"$LOG_FILE" 2>&1); then
    log "docker compose up failed"
    return 1
  fi

  if ! wait_healthy 120; then
    log "container did not become healthy after the rebuild"
    return 1
  fi

  INSTALLED=$(container_ytdlp_version)
  log "rebuilt container reports yt-dlp ${INSTALLED:-unknown}"

  if ! selftest; then
    log "self-test after rebuild failed: $SELFTEST_ERROR"
    return 1
  fi
  return 0
}

rollback() { # rollback <reason>
  local reason="$1"

  if docker image inspect "$PREVIOUS_IMAGE" >/dev/null 2>&1; then
    log "rolling back to $PREVIOUS_IMAGE"
    docker tag "$PREVIOUS_IMAGE" "$IMAGE" >/dev/null 2>&1

    if (cd "$COMPOSE_DIR" && docker compose up -d --no-build --force-recreate >>"$LOG_FILE" 2>&1) \
       && wait_healthy 120; then
      INSTALLED=$(container_ytdlp_version)
      if selftest; then
        SELFTEST="passed"
        finish "degraded" "rolled back: $reason" "$reason"
        return
      fi
      log "self-test still fails after rollback: $SELFTEST_ERROR"
    else
      log "rollback container did not become healthy"
    fi
  else
    log "no previous image available for rollback"
  fi

  SELFTEST="failed"
  finish "failed" "update/repair failed: $reason" "${SELFTEST_ERROR:-$reason}"
}

main() {
  mkdir -p "$DATA_DIR"
  rotate_log
  exec 9>/var/lock/ytmp3-maintenance.lock
  if ! flock -n 9; then
    log "another maintenance run is already in progress; exiting"
    exit 0
  fi

  log "=== nightly maintenance start ==="

  if ! wait_healthy 10; then
    log "container is not healthy; trying to start it"
    (cd "$COMPOSE_DIR" && docker compose up -d --no-build >>"$LOG_FILE" 2>&1) || true
    if ! wait_healthy 90; then
      SELFTEST_ERROR="container is not healthy"
      finish "failed" "container down" "$SELFTEST_ERROR"
    fi
  fi

  INSTALLED=$(container_ytdlp_version)
  LATEST=$(latest_ytdlp_version)
  log "installed yt-dlp: ${INSTALLED:-unknown}; latest release: ${LATEST:-unknown}"

  if selftest; then
    SELFTEST="passed"
    if [ -n "$LATEST" ] && [ "$LATEST" != "$INSTALLED" ]; then
      local old_version="${INSTALLED:-?}"
      log "new yt-dlp release available: $old_version -> $LATEST"
      if rebuild_and_verify; then
        finish "ok" "updated $old_version -> $LATEST"
      fi
      rollback "update to $LATEST failed: $SELFTEST_ERROR"
    else
      finish "ok" "checked"
    fi
  else
    SELFTEST="failed"
    log "self-test failed: $SELFTEST_ERROR"
    log "rebuilding to repair"

    if rebuild_and_verify; then
      SELFTEST="passed"
      finish "ok" "repaired after failed self-test"
    fi
    rollback "self-test failed and rebuild did not fix it ($SELFTEST_ERROR)"
  fi
}

main
