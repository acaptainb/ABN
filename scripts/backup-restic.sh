#!/usr/bin/env bash
set -euo pipefail

# Nightly encrypted backup of PostgreSQL 18 + data/documents to Cloudflare R2 or Backblaze B2 via restic.
# Pings owner Telegram DM immediately on any failure.
#
# Required env:
#   RESTIC_REPOSITORY       e.g. s3:https://<account_id>.r2.cloudflarestorage.com/abn-backups
#   RESTIC_PASSWORD_FILE    path to restic passphrase file (chmod 600)
#   ABN_BACKUP_DATABASE_URL admin/owner Postgres connection string (not abn_app DATABASE_URL, which
#                           cannot read restricted tables like login_attempts); defaults to ABN_DB=abn
# Optional env:
#   ABN_DB                  database name when ABN_BACKUP_DATABASE_URL is unset (default: abn)
#   ABN_BACKUP_STAGE_DIR    fixed dump staging directory (default: data/backup-stage; the dump is deleted after each run)
#   ABN_DOCS_DIR            uploaded documents (default: data/documents)
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (for R2/S3)
#   B2_ACCOUNT_ID / B2_ACCOUNT_KEY             (for Backblaze B2)
#   TELEGRAM_BOT_TOKEN / TELEGRAM_OWNER_CHAT_ID (for failure alerts)

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOCS_DIR="${ABN_DOCS_DIR:-$ROOT/data/documents}"
STAGE_DIR="${ABN_BACKUP_STAGE_DIR:-$ROOT/data/backup-stage}"
umask 077
now() { date '+%Y-%m-%dT%H:%M:%S%z'; }   # `date -Is` is Linux only
mkdir -p "$STAGE_DIR"
chmod 700 "$STAGE_DIR"
DUMP_FILE="$STAGE_DIR/abn.pgdump"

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
  rm -f "$DUMP_FILE"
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

echo "[$(now)] Dumping Postgres database..."
if [ -n "${ABN_BACKUP_DATABASE_URL:-}" ]; then
  pg_dump --format=custom --no-owner --file="$DUMP_FILE" "$ABN_BACKUP_DATABASE_URL"
else
  pg_dump --format=custom --no-owner --file="$DUMP_FILE" "${ABN_DB:-abn}"
fi

# Ensure repo is initialized on first run
if ! restic cat config >/dev/null 2>&1; then
  echo "[$(now)] Initializing restic repository..."
  restic init
fi

TARGETS=("$DUMP_FILE")
if [ -d "$DOCS_DIR" ]; then
  TARGETS+=("$DOCS_DIR")
else
  echo "warning: $DOCS_DIR does not exist, so only the database is backed up (set ABN_DOCS_DIR if documents are elsewhere)" >&2
fi

echo "[$(now)] Running restic backup..."
restic backup --tag abn-nightly "${TARGETS[@]}"

echo "[$(now)] Applying retention policy..."
restic forget --prune --tag abn-nightly --group-by host,tags --keep-daily 14 --keep-weekly 8 --keep-monthly 6

echo "[$(now)] Backup completed cleanly."
