#!/usr/bin/env bash
set -euo pipefail

# Nightly encrypted backup of PostgreSQL 18 + data/documents to Cloudflare R2 or Backblaze B2 via restic.
# Pings owner Telegram DM immediately on any failure.
#
# Required env:
#   RESTIC_REPOSITORY      e.g. s3:https://<account_id>.r2.cloudflarestorage.com/abn-backups
#   RESTIC_PASSWORD_FILE   path to restic passphrase file (chmod 600)
#   DATABASE_URL           postgres connection string (or PGHOST/PGUSER/PGDATABASE)
# Optional env:
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (for R2/S3)
#   B2_ACCOUNT_ID / B2_ACCOUNT_KEY             (for Backblaze B2)
#   TELEGRAM_BOT_TOKEN / TELEGRAM_OWNER_CHAT_ID (for failure alerts)

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOCS_DIR="${ABN_DOCS_DIR:-$ROOT/data/documents}"
TMP_DIR="$(mktemp -d)"
DUMP_FILE="$TMP_DIR/abn.pgdump"

notify_telegram() {
  local text="$1"
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_OWNER_CHAT_ID:-}" ]; then
    curl -fsS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      -d "chat_id=${TELEGRAM_OWNER_CHAT_ID}" \
      --data-urlencode "text=${text}" >/dev/null || true
  fi
}

cleanup() {
  local rc=$?
  rm -rf "$TMP_DIR"
  if [ "$rc" -ne 0 ]; then
    notify_telegram "ABN BACKUP FAILED (exit $rc) on $(hostname) at $(date -u '+%Y-%m-%d %H:%M UTC'). Check restic logs immediately."
  fi
}
trap cleanup EXIT

command -v restic >/dev/null 2>&1 || { echo "error: restic is required" >&2; exit 1; }
command -v pg_dump >/dev/null 2>&1 || { echo "error: pg_dump is required" >&2; exit 1; }

if [ -z "${RESTIC_REPOSITORY:-}" ]; then
  echo "error: RESTIC_REPOSITORY is not set" >&2
  exit 1
fi

umask 077
echo "[$(date -Is)] Dumping Postgres database..."
if [ -n "${DATABASE_URL:-}" ]; then
  pg_dump --format=custom --no-owner --no-privileges --file="$DUMP_FILE" "$DATABASE_URL"
else
  pg_dump --format=custom --no-owner --no-privileges --file="$DUMP_FILE"
fi

# Ensure repo is initialized on first run
if ! restic cat config >/dev/null 2>&1; then
  echo "[$(date -Is)] Initializing restic repository..."
  restic init
fi

TARGETS=("$DUMP_FILE")
if [ -d "$DOCS_DIR" ]; then
  TARGETS+=("$DOCS_DIR")
fi

echo "[$(date -Is)] Running restic backup..."
restic backup --tag abn-nightly "${TARGETS[@]}"

echo "[$(date -Is)] Applying retention policy..."
restic forget --prune --keep-daily 14 --keep-weekly 8 --keep-monthly 6

echo "[$(date -Is)] Backup completed cleanly."
