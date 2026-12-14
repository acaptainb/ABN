#!/usr/bin/env bash
# Create (or rebuild) the local ABN database.
#   ./db/setup.sh          create if missing, apply migrations + seeds
#   ./db/setup.sh --reset  drop and recreate (destroys local data)
set -euo pipefail
cd "$(dirname "$0")"

DB="${ABN_DB:-abn}"
export PATH="/opt/homebrew/opt/postgresql@18/bin:$PATH"

if [[ "${1:-}" == "--reset" ]]; then
  dropdb --if-exists "$DB"
fi

if ! psql -d postgres -Atc "select 1 from pg_database where datname='$DB'" | grep -q 1; then
  createdb "$DB"
  echo "created database $DB"
fi

psql -v ON_ERROR_STOP=1 -q -d "$DB" -c "create table if not exists schema_migrations (name text primary key, applied_at timestamptz default now())"

for f in migrations/*.sql; do
  name="$(basename "$f")"
  if ! psql -d "$DB" -Atc "select 1 from schema_migrations where name='$name'" | grep -q 1; then
    echo "applying $name"
    psql -v ON_ERROR_STOP=1 -q -o /dev/null -d "$DB" -1 -f "$f"
    psql -v ON_ERROR_STOP=1 -q -d "$DB" -c "insert into schema_migrations (name) values ('$name')"
  fi
done

psql -v ON_ERROR_STOP=1 -q -o /dev/null -d "$DB" -1 -f seed/base.sql
if [[ -z "${ABN_SKIP_LOCAL:-}" && -f seed/local.sql ]]; then
  psql -v ON_ERROR_STOP=1 -q -d "$DB" -1 -f seed/local.sql
  echo "applied local seed"
fi
echo "database $DB is ready"
