#!/usr/bin/env bash
# ABN home-server health watchdog (Phase 1 #10 / Phase 4 §11.1).
# Asks the website how it, the database and the background worker are doing; tells the owner in Telegram when that changes.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ABN_ENV_FILE:-$ROOT/web/.env.local}"
PORT="${ABN_PORT:-3000}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck source=/dev/null
  source "$ENV_FILE"
  set +a
fi

STATE="$ROOT/data/watchdog.state"      # what was wrong last time: one message when something breaks, one when it's fine again
problems=()

say() {
  echo "[abn-watchdog] $1" >&2
  if [[ -n "${TELEGRAM_BOT_TOKEN:-}" && -n "${TELEGRAM_OWNER_CHAT_ID:-}" ]]; then
    # the token goes in through stdin, so it doesn't show in the process list
    printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" |
      curl -fsS --max-time 15 -K - --data-urlencode "chat_id=${TELEGRAM_OWNER_CHAT_ID}" --data-urlencode "text=ABN on $(hostname): $1" >/dev/null || true
  fi
}

health="$(curl -sS --max-time 10 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
if ! grep -q '"ok":true' <<<"$health"; then
  if command -v pg_isready >/dev/null 2>&1 && ! pg_isready -q; then problems+=("the database isn't running"); else problems+=("the website doesn't answer"); fi
elif grep -q '"worker":"stopped"' <<<"$health"; then
  problems+=("the background worker stopped: no reminders, emails or GPS updates")
fi

now="$(IFS=';'; echo "${problems[*]-}")"
before="$(cat "$STATE" 2>/dev/null || true)"
if [[ "$now" != "$before" ]]; then
  mkdir -p "$(dirname "$STATE")"
  printf '%s' "$now" >"$STATE"
  if [[ -n "$now" ]]; then say "$now"; else say "everything works again"; fi
fi
[[ -z "$now" ]] || exit 1
echo "[abn-watchdog] OK"
