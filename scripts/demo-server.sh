#!/usr/bin/env bash
# Run ABN against the DEMO database on port 3001 (separate build folder, so it can run next to the real app).
set -euo pipefail
cd "$(dirname "$0")/../web"
export DATABASE_URL="postgres://abn_app:abn_app_local@localhost:5432/abn_demo"
export NEXT_DIST_DIR=".next-demo"
export ABN_DEMO=1
# DEMO AI inbox uses saved answers for the sample emails unless a local model is configured
if [[ -z "${OLLAMA_MODEL:-}" ]]; then export ABN_AI_PROVIDER="${ABN_AI_PROVIDER:-fixture}"; export ABN_AI_FIXTURE_DIR="$PWD/../ingest/tests/fixtures/email"; fi
export ABN_DEMO_GPS_SPEED="${ABN_DEMO_GPS_SPEED:-20}"   # demo trucks move 20× faster than real time
exec npx next dev -H 127.0.0.1 -p 3001
