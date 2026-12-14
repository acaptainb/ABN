#!/usr/bin/env bash
# ABN home-server health watchdog (Phase 1 #10 / Phase 4 §11.1).
# Checks PostgreSQL, Next.js /api/health, and worker_heartbeats freshness; pings Telegram DM on failure.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ABN_ENV_FILE:-$ROOT/web/.env.local}"
PORT="${ABN_PORT:-3000}"
MAX_STALE_SEC="${ABN_HEARTBEAT_MAX_AGE_SEC:-600}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck source=/dev/null
  source "$ENV_FILE"
  set +a
fi

alert() {
  local msg="$1"
  echo "[abn-watchdog] ALERT: $msg" >&2
  if [[ -n "${TELEGRAM_BOT_TOKEN:-}" && -n "${TELEGRAM_OWNER_CHAT_ID:-}" ]]; then
    curl -fsS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      -d "chat_id=${TELEGRAM_OWNER_CHAT_ID}" \
      --data-urlencode "text=ABN WATCHDOG on $(hostname): ${msg}" >/dev/null || true
  fi
}

failures=0

if ! pg_isready -q; then
  alert "PostgreSQL is not reachable"
  failures=$((failures + 1))
fi

health_url="http://127.0.0.1:${PORT}/api/health"
if ! health_json="$(curl -fsS --max-time 5 "$health_url" 2>/dev/null)" || ! grep -q '"ok":true' <<<"$health_json"; then
  alert "Web health check failed at $health_url"
  failures=$((failures + 1))
fi

if [[ -n "${ABN_BACKUP_DATABASE_URL:-}" || -n "${DATABASE_URL:-}" ]]; then
  db_url="${ABN_BACKUP_DATABASE_URL:-$DATABASE_URL}"
  stale="$(psql "$db_url" -X -t -A -c "
    select count(*) from worker_heartbeats
     where beat_at < now() - make_interval(secs => ${MAX_STALE_SEC})
        or status <> 'ok';
  " 2>/dev/null || echo "err")"
  if [[ "$stale" == "err" ]]; then
    alert "Could not query worker_heartbeats"
    failures=$((failures + 1))
  elif [[ "$stale" -gt 0 ]]; then
    alert "${stale} worker heartbeat(s) stale (> ${MAX_STALE_SEC}s) or reporting error"
    failures=$((failures + 1))
  fi
fi

if [[ -n "${VAPID_PUBLIC_KEY:-}" && -n "${VAPID_PRIVATE_KEY:-}" ]] && command -v node >/dev/null 2>&1; then
  node --experimental-strip-types "$ROOT/web/scripts/dispatch-push.ts" || \
    echo "[abn-watchdog] WARN: push dispatcher exited non-zero" >&2
fi

if [[ -n "${DATABASE_URL:-}${ABN_BACKUP_DATABASE_URL:-}" ]] && command -v node >/dev/null 2>&1; then
  node --experimental-strip-types "$ROOT/web/scripts/dispatch-mail.ts" || \
    echo "[abn-watchdog] WARN: mail dispatcher exited non-zero" >&2
fi

if [[ "$failures" -gt 0 ]]; then
  exit 1
fi
echo "[abn-watchdog] OK"
