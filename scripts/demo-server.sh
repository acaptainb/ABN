#!/usr/bin/env bash
# Run ABN against the DEMO database on port 3001 (separate build folder, so it can run next to the real app).
set -euo pipefail
cd "$(dirname "$0")/../web"
export DATABASE_URL="postgres://abn_app:abn_app_local@localhost:5432/abn_demo"
export NEXT_DIST_DIR=".next-demo"
export ABN_DEMO=1
exec npx next dev -p 3001
