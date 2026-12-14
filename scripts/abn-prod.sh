#!/usr/bin/env bash
# Production launcher & health check for ABN on the always-on home server.
# Binds Next.js strictly to 127.0.0.1 (exposed only through Cloudflare Tunnel / Tailscale)
# and launches the persistent Python worker with ABN_WORKER=external.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WEB_DIR="$ROOT/web"
PY="$ROOT/ingest/.venv/bin/python"
PORT="${ABN_PORT:-3000}"

if [[ ! -f "$WEB_DIR/.env.local" ]]; then
  echo "ERROR: $WEB_DIR/.env.local missing" >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source "$WEB_DIR/.env.local"
set +a

echo "[abn-prod] Checking PostgreSQL..."
pg_isready -q || { echo "ERROR: PostgreSQL not reachable" >&2; exit 1; }

if command -v ollama >/dev/null 2>&1; then
  if ! ollama list 2>/dev/null | grep -q "qwen3-vl:8b-instruct"; then
    echo "[abn-prod] WARNING: qwen3-vl:8b-instruct not found in Ollama (run: ollama pull qwen3-vl:8b-instruct)" >&2
  fi
fi

if [[ ! -x "$PY" ]]; then
  echo "ERROR: Python virtualenv missing at $PY (run ingest/setup.sh)" >&2
  exit 1
fi

export ABN_WORKER=external
export OLLAMA_MAX_LOADED_MODELS="${OLLAMA_MAX_LOADED_MODELS:-1}"

cd "$WEB_DIR"
if [[ ! -d ".next" ]]; then
  echo "[abn-prod] Building Next.js production bundle..."
  npx next build --webpack
fi

echo "[abn-prod] Starting ABN Python worker..."
(cd "$ROOT" && "$PY" -m ingest worker) &
WORKER_PID=$!

echo "[abn-prod] Starting Next.js on 127.0.0.1:$PORT..."
npx next start -H 127.0.0.1 -p "$PORT" &
WEB_PID=$!
trap 'kill "$WEB_PID" "$WORKER_PID" 2>/dev/null || true' EXIT INT TERM
wait "$WEB_PID"
