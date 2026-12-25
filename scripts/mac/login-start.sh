#!/bin/bash
# Login bootstrap. Lives on the internal disk so launchd can start it before the SSD is allowed.
# ROOT is filled in by: scripts/mac/abn.sh install
set -euo pipefail

ROOT="__ABN_ROOT__"
SSD="/Volumes/ssd"
WAIT_SECS="${SSD_WAIT_SECS:-180}"
PROBE_SECS="${SSD_PROBE_SECS:-8}"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

mounted() { /sbin/mount | grep -q " on ${SSD} "; }

# A launchd process that opens a file on a removable volume can sit in open() until Allow is clicked.
probe_ssd() {
  local marker="$ROOT/scripts/mac/abn.sh"
  ( test -r "$marker" ) &
  local pid=$! waited=0 warned=0
  while kill -0 "$pid" 2>/dev/null; do
    if (( waited >= PROBE_SECS && warned == 0 )); then
      log "macOS is asking permission to use the external disk. Click Allow, then wait."
      warned=1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  wait "$pid"
}

waited=0
until mounted; do
  if (( waited >= WAIT_SECS )); then
    log "The external disk ${SSD} is not mounted. Plug it in, then start ABN again."
    exit 1
  fi
  sleep 2
  waited=$((waited + 2))
done

probe_ssd
exec /bin/bash "$ROOT/scripts/mac/abn.sh" supervise
