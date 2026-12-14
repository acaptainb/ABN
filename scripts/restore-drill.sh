#!/usr/bin/env bash
set -euo pipefail

# Weekly automated scratch-DB restore drill for ABN encrypted restic backups.
# Restores the latest snapshot's pg_dump into a temporary database, verifies core
# table row counts and abn_app grants/RLS access, drops the scratch DB, and alerts on failure.
#
# Fresh-host prerequisite (before pg_restore):
#   CREATE ROLE abn_app LOGIN PASSWORD '<secret>';
#   CREATE ROLE abn_ai NOLOGIN;
#   GRANT abn_ai TO abn_app WITH INHERIT FALSE, SET TRUE;
#
# Required env:
#   RESTIC_REPOSITORY      restic repo URL
#   RESTIC_PASSWORD_FILE   path to restic passphrase file (or RESTIC_PASSWORD)
#   PGADMIN_URL            superuser/createdb connection URL to local Postgres (default: postgres://localhost:5432/postgres)
# Optional env:
#   TELEGRAM_BOT_TOKEN / TELEGRAM_OWNER_CHAT_ID
#   NOTIFY_ON_OK=1         also send a Telegram confirmation on success

PGADMIN_URL="${PGADMIN_URL:-postgres://localhost:5432/postgres}"
SCRATCH_DB="abn_restore_drill_$(date '+%Y%m%d_%H%M%S')"
TMP_DIR="$(mktemp -d)"
now() { date '+%Y-%m-%dT%H:%M:%S%z'; }   # `date -Is` is Linux only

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
  psql "$PGADMIN_URL" -v ON_ERROR_STOP=0 -c "DROP DATABASE IF EXISTS \"$SCRATCH_DB\" WITH (FORCE);" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
  if [ "$rc" -ne 0 ]; then
    notify_telegram "ABN WEEKLY RESTORE DRILL FAILED (exit $rc) on $(hostname) at $(date -u '+%Y-%m-%d %H:%M UTC'). Verify backups now!"
  fi
}
trap cleanup EXIT

command -v restic >/dev/null 2>&1 || { echo "error: restic is required" >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "error: pg_restore is required" >&2; exit 1; }
command -v psql >/dev/null 2>&1 || { echo "error: psql is required" >&2; exit 1; }

if [ -z "${RESTIC_REPOSITORY:-}" ]; then
  echo "error: RESTIC_REPOSITORY is not set" >&2
  exit 1
fi

echo "[$(now)] Checking restic repository integrity (subset)..."
restic check --read-data-subset=5%

echo "[$(now)] Restoring latest abn.pgdump from restic into $TMP_DIR..."
restic restore latest --tag abn-nightly --include "*abn.pgdump" --target "$TMP_DIR"

DUMP_PATH="$(find "$TMP_DIR" -name 'abn.pgdump' -type f | head -n 1)"
if [ -z "$DUMP_PATH" ]; then
  echo "error: abn.pgdump not found inside latest restic snapshot" >&2
  exit 1
fi

echo "[$(now)] Ensuring abn_app and abn_ai roles exist..."
psql "$PGADMIN_URL" -v ON_ERROR_STOP=1 -c "
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abn_ai') THEN
      CREATE ROLE abn_ai NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abn_app') THEN
      CREATE ROLE abn_app LOGIN;
    END IF;
  END \$\$;
  GRANT abn_ai TO abn_app WITH INHERIT FALSE, SET TRUE;
"

echo "[$(now)] Creating scratch DB $SCRATCH_DB..."
psql "$PGADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$SCRATCH_DB\";"

PG_BASE="${PGADMIN_URL%%\?*}"
PG_QUERY=""
[[ "$PGADMIN_URL" == *\?* ]] && PG_QUERY="?${PGADMIN_URL#*\?}"
if [[ "$PG_BASE" =~ ^postgres(ql)?://[^/]+/[^/]+$ ]]; then
  SCRATCH_URL="${PG_BASE%/*}/${SCRATCH_DB}${PG_QUERY}"
else
  SCRATCH_URL="${PG_BASE%/}/${SCRATCH_DB}${PG_QUERY}"
fi
echo "[$(now)] Running pg_restore into $SCRATCH_DB..."
pg_restore --no-owner --exit-on-error --dbname="$SCRATCH_URL" "$DUMP_PATH"

echo "[$(now)] Verifying that the app's own user can read the restored database..."
NEEDS_SETUP="$(psql "$SCRATCH_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "SET ROLE abn_app" -c "SELECT app.needs_setup()")"
EXPECTED="$(psql "$SCRATCH_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "SELECT NOT EXISTS (SELECT 1 FROM users)")"   # true before the first user exists
psql "$SCRATCH_URL" -X -q -v ON_ERROR_STOP=1 -c "SET ROLE abn_app" -c "SELECT count(*) FROM loads" >/dev/null
if [ "$NEEDS_SETUP" != "$EXPECTED" ]; then
  echo "error: app.needs_setup() as abn_app returned '$NEEDS_SETUP' (expected '$EXPECTED')" >&2
  exit 1
fi

echo "[$(now)] Verifying core tables..."
COUNTS="$(psql "$SCRATCH_URL" -t -A -v ON_ERROR_STOP=1 -c "
  SELECT format('orgs=%s entities=%s trucks=%s people=%s loads=%s docs=%s settlements=%s',
    (SELECT count(*) FROM orgs),
    (SELECT count(*) FROM entities),
    (SELECT count(*) FROM trucks),
    (SELECT count(*) FROM people),
    (SELECT count(*) FROM loads),
    (SELECT count(*) FROM documents),
    (SELECT count(*) FROM settlements));
")"
DOC_ROWS="$(psql "$SCRATCH_URL" -X -t -A -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM documents")"
RESTIC_LS="$(restic ls latest --tag abn-nightly --json)"
DOC_FILES="$(printf '%s\n' "$RESTIC_LS" | grep '"type":"file"' | grep -vc 'abn\.pgdump' || true)"
if [ "$DOC_ROWS" -gt 0 ] && [ "$DOC_FILES" -eq 0 ]; then
  echo "error: the database lists $DOC_ROWS documents but the backup holds no document files" >&2
  exit 1
fi
COUNTS="$COUNTS doc_files=$DOC_FILES"
echo "[$(now)] Verified scratch restore: $COUNTS"

if [ "${NOTIFY_ON_OK:-0}" = "1" ]; then
  notify_telegram "ABN weekly restore drill PASSED on $(hostname): $COUNTS"
fi
