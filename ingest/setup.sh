#!/usr/bin/env bash
# Create the Python environment used by importers, alert rules and settlements.
set -euo pipefail
cd "$(dirname "$0")"
PY="${PYTHON:-python3.13}"
command -v "$PY" >/dev/null || PY=python3
"$PY" -m venv .venv
.venv/bin/pip install -q --upgrade pip
.venv/bin/pip install -q -r requirements.txt
# the small search model (67 MB, once); without it documents are still searchable by words and numbers
(cd .. && ingest/.venv/bin/python -m ingest.chunks) || echo "Search model not downloaded (offline?). Run this script again later."
echo "ingest environment ready (.venv)"
