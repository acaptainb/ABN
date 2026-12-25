#!/bin/bash
# Mac control for ABN: start, stop, restart, status, install, uninstall, logs, demo.
# Never kills a process it did not start. Never starts or stops Homebrew Postgres.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd -P)"
# shellcheck source=settings.sh
source "$HERE/settings.sh"

WEB="$ROOT/web"
PY="$ROOT/ingest/.venv/bin/python"
DATA="$ROOT/data/mac"
RUN="$DATA/run"
PORT="${ABN_PORT:-3000}"
DEMO_PORT="${ABN_DEMO_PORT:-3001}"
LABEL="com.abn.mac"
AGENT_DIR="${HOME}/Library/LaunchAgents"
AGENT_PLIST="$AGENT_DIR/${LABEL}.plist"
SUPPORT="${HOME}/Library/Application Support/ABN"
HELPER="$SUPPORT/ABN Helper.app"      # tiny; on the internal disk because it waits for the SSD
AGENT_LOG_DIR="${HOME}/Library/Logs/ABN"
SSD="/Volumes/ssd"

export PATH="/opt/homebrew/bin:/opt/homebrew/opt/postgresql@18/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

say() { echo "$*"; }
err() { echo "$*" >&2; }

on_ssd() { [[ "$ROOT" == "$SSD"/* ]]; }

mounted() { /sbin/mount | grep -q " on ${SSD} "; }

# Hung open() on a removable volume: wait, and tell the owner to click Allow.
probe_path() {
  local path="$1" pid waited=0 warned=0
  ( test -r "$path" ) &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if (( waited >= SSD_PROBE_SECS && warned == 0 )); then
      err "macOS is asking permission to use the external disk. Click Allow."
      warned=1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  wait "$pid"
}

ensure_dirs() { mkdir -p "$DATA" "$RUN"; }

wait_for_ssd() {
  on_ssd || return 0
  local waited=0
  until mounted; do
    if (( waited >= SSD_WAIT_SECS )); then
      err "The external disk $SSD is not mounted. Plug it in and try again."
      exit 1
    fi
    say "Waiting for the external disk $SSD..."
    sleep 2
    waited=$((waited + 2))
  done
  probe_path "$ROOT/scripts/mac/abn.sh"
}

cap_log() {
  local f="$1"
  [[ -f "$f" ]] || return 0
  local size
  size=$(wc -c <"$f" | tr -d ' ')
  if (( size > LOG_CAP_BYTES )); then
    mv -f "$f" "$f.1"
    : >"$f"
  fi
}

# While the programs run they keep writing to the same file, so shorten it in place.
trim_logs() {
  local f
  for f in "$DATA"/*.log; do
    [[ -f "$f" ]] || continue
    if (( $(wc -c <"$f") > LOG_CAP_BYTES )); then cp -f "$f" "$f.1"; : >"$f"; fi
  done
}

log_file() {
  local f="$DATA/$1.log"
  cap_log "$f"
  echo "$f"
}

pid_alive() {
  local pid="${1:-}"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

read_pid() {
  local f="$RUN/$1.pid"
  [[ -f "$f" ]] && cat "$f" || true
}

ours() {
  local name="$1" pid cmd
  pid="$(read_pid "$name")"
  pid_alive "$pid" || return 1
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  [[ "$cmd" == *"$2"* ]]
}

save_pid() { echo "$2" >"$RUN/$1.pid"; }

# launch NAME FOLDER COMMAND...  "exec" matters: the saved pid must be the program itself, not a shell around it.
launch() {
  local name="$1" dir="$2" log
  shift 2
  log="$(log_file "$name")"
  ( cd "$dir" && exec nohup "$@" ) >>"$log" 2>&1 </dev/null &
  save_pid "$name" $!
}

# A program and everything it started (npx → next → its workers).
family() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null || true); do family "$c"; done
  echo "$1"
}

clear_pid() { rm -f "$RUN/$1.pid"; }

port_pid() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true
}

stop_ours() {
  local name="$1" needle="$2" pid
  pid="$(read_pid "$name")"
  if ours "$name" "$needle"; then
    local all p i=0
    all="$(family "$pid")"
    for p in $all; do kill "$p" 2>/dev/null || true; done
    for p in $all; do
      while pid_alive "$p" && (( i < 40 )); do sleep 0.25; i=$((i + 1)); done
      if pid_alive "$p"; then kill -9 "$p" 2>/dev/null || true; fi
    done
  elif pid_alive "$pid"; then
    err "$name pid $pid is not the process ABN started; leaving it alone."
  fi
  clear_pid "$name"
}

load_env() {
  if [[ ! -f "$WEB/.env.local" ]]; then
    err "Missing $WEB/.env.local"
    exit 1
  fi
  set -a
  # shellcheck source=/dev/null
  source "$WEB/.env.local"
  set +a
  # Mac keep-alive wins over a 24h default in the app, unless .env.local set one.
  export OLLAMA_KEEP_ALIVE="${OLLAMA_KEEP_ALIVE:-5m}"
  export OLLAMA_MODEL="${OLLAMA_MODEL:-qwen3-vl:8b-instruct}"
  export ABN_WORKER=external
}

need_build() {
  local stamp="$WEB/.next/BUILD_ID"
  [[ -f "$stamp" ]] || return 0
  local newer
  newer="$(find "$WEB/app" "$WEB/lib" "$WEB/public" "$WEB/package.json" "$WEB/package-lock.json" \
    "$WEB/next.config.ts" "$WEB/tsconfig.json" "$WEB/postcss.config.mjs" \
    -newer "$stamp" 2>/dev/null | head -n 1 || true)"
  [[ -n "$newer" ]]
}

build_web() {
  if need_build; then
    say "Rebuilding the website (source is newer than the last build)..."
    (cd "$WEB" && ./node_modules/.bin/next build --webpack)
  else
    say "Website build is up to date."
  fi
}

check_postgres() {
  if ! pg_isready -q; then
    err "PostgreSQL is not reachable. It should already be running as a Homebrew service."
    exit 1
  fi
  say "PostgreSQL is up."
}

ollama_up() { curl -fsS --max-time 2 "http://${OLLAMA_HOST}/api/tags" >/dev/null 2>&1; }

start_ollama() {
  if ollama_up; then
    say "Ollama is already running."
    return 0
  fi
  if [[ ! -x /opt/homebrew/bin/ollama ]]; then
    err "Ollama is not installed at /opt/homebrew/bin/ollama. The website will run; local AI will not."
    return 0
  fi
  say "Starting Ollama..."
  launch ollama "$ROOT" /opt/homebrew/bin/ollama serve
  local i=0
  until ollama_up; do
    if (( i >= 30 )); then
      err "Ollama did not start. See $DATA/ollama.log"
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
}

start_valhalla() {
  if [[ ! -f "$VALHALLA_CONFIG" ]]; then
    say "Valhalla config is not built yet; skipping truck routing."
    return 0
  fi
  if [[ ! -x "$VALHALLA_BIN" ]]; then
    err "Valhalla binary missing at $VALHALLA_BIN; skipping truck routing."
    return 0
  fi
  if [[ -n "$(port_pid "$VALHALLA_PORT")" ]]; then
    if ours valhalla valhalla_service; then
      say "Valhalla is already running."
    else
      say "Port $VALHALLA_PORT is in use by another program; leaving it alone."
    fi
    return 0
  fi
  say "Starting Valhalla..."
  launch valhalla "$ROOT" "$VALHALLA_BIN" "$VALHALLA_CONFIG" "$VALHALLA_THREADS"
}

worker_running() {
  ours worker "ingest worker" && return 0
  pgrep -f "[p]ython.*-m ingest worker" >/dev/null 2>&1
}

start_worker() {
  if worker_running; then
    if ours worker "ingest worker"; then
      say "Python worker is already running."
    else
      say "A Python worker is already running; not starting a second one."
    fi
    return 0
  fi
  if [[ ! -x "$PY" ]]; then
    err "Python environment missing at $PY (run ingest/setup.sh)"
    exit 1
  fi
  say "Starting the Python worker..."
  launch worker "$ROOT" "$PY" -m ingest worker
}

start_web() {
  if ours web "next"; then
    say "Website is already running."
    return 0
  fi
  local taken
  taken="$(port_pid "$PORT")"
  if [[ -n "$taken" ]]; then
    err "Port $PORT is already in use by pid $taken, which ABN did not start."
    return 1
  fi
  say "Starting the website on 127.0.0.1:$PORT..."
  launch web "$WEB" ./node_modules/.bin/next start -H 127.0.0.1 -p "$PORT"      # it renames itself to "next-server (v…)"
}

health_ok() {
  curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null | grep -q '"ok":true'
}

wait_health() {
  local waited=0 warned=0
  until health_ok; do
    if (( waited >= SSD_PROBE_SECS && warned == 0 )) && on_ssd; then
      err "The website is not answering yet. If macOS asked to use the external disk, click Allow."
      warned=1
    fi
    if (( waited >= HEALTH_WAIT_SECS )); then
      err "ABN did not become healthy. See $DATA/web.log and $DATA/worker.log"
      if on_ssd; then
        err "If a permission box is on screen, click Allow and run start again."
      fi
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  say "ABN is ready at http://localhost:$PORT"
}

cmd_start() {
  wait_for_ssd
  ensure_dirs
  rm -f "$RUN/stopped"
  load_env
  check_postgres
  start_ollama
  start_valhalla
  build_web
  start_worker
  start_web
  wait_health
}

cmd_stop() {
  ensure_dirs
  touch "$RUN/stopped"      # tells the login helper to leave ABN off until the next start or login
  stop_ours web "next"
  stop_ours worker "ingest worker"
  stop_ours valhalla "valhalla_service"
  stop_ours ollama "ollama serve"
  say "Stopped the ABN processes this script started. PostgreSQL was left running."
}

cmd_status() {
  wait_for_ssd
  ensure_dirs
  printf 'postgres  %s\n' "$(pg_isready -q && echo up || echo down)"
  printf 'ollama    %s\n' "$(ollama_up && echo up || echo down)"
  if [[ -f "$VALHALLA_CONFIG" ]]; then
    printf 'valhalla  %s\n' "$( [[ -n "$(port_pid "$VALHALLA_PORT")" ]] && echo up || echo down)"
  else
    printf 'valhalla  skipped (no config yet)\n'
  fi
  printf 'web       %s\n' "$(health_ok && echo up || echo down)"
  printf 'worker    %s\n' "$(worker_running && echo up || echo down)"
  printf 'demo      %s\n' "$( [[ -n "$(port_pid "$DEMO_PORT")" ]] && echo up || echo down)"
}

cmd_logs() {
  wait_for_ssd
  ensure_dirs
  touch "$DATA/web.log" "$DATA/worker.log" "$DATA/ollama.log" "$DATA/valhalla.log" "$DATA/demo.log"
  tail -n 80 "$DATA/web.log" "$DATA/worker.log" "$DATA/ollama.log" "$DATA/valhalla.log" "$DATA/demo.log"
}

cmd_demo_start() {
  wait_for_ssd
  ensure_dirs
  if [[ -n "$(port_pid "$DEMO_PORT")" ]]; then
    if ours demo "n"; then
      say "Demo is already running."
    else
      err "Port $DEMO_PORT is already in use by a program ABN did not start."
      exit 1
    fi
    return 0
  fi
  say "Starting the demo on 127.0.0.1:$DEMO_PORT..."
  launch demo "$ROOT" /bin/bash "$ROOT/scripts/demo-server.sh"
  say "Demo: http://localhost:$DEMO_PORT"
}

cmd_demo_stop() {
  ensure_dirs
  stop_ours demo "n"      # npm, npx, node or next, depending on the moment
  say "Demo stopped if this script had started it."
}

build_helper() {
  mkdir -p "$SUPPORT" "$AGENT_LOG_DIR"
  local new="$DATA/helper" src="$HERE/helper.c"
  # Rebuilding changes its signature, and macOS would ask for the disk again: only when the source changed.
  if [[ -x "$HELPER/Contents/MacOS/abn-helper" ]] && cmp -s "$src" "$HELPER/Contents/Resources/helper.c" \
    && grep -qF "$ROOT" "$HELPER/Contents/Resources/root"; then return 0; fi
  command -v clang >/dev/null || { err "Apple's command line tools are missing. Run: xcode-select --install"; exit 1; }
  rm -rf "$HELPER"
  mkdir -p "$HELPER/Contents/MacOS" "$HELPER/Contents/Resources"
  clang -O2 -Wall -DABN_ROOT="\"$ROOT\"" -o "$HELPER/Contents/MacOS/abn-helper" "$src"
  cp "$src" "$HELPER/Contents/Resources/helper.c"
  echo "$ROOT" >"$HELPER/Contents/Resources/root"
  cat >"$HELPER/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.abn.helper</string>
  <key>CFBundleName</key><string>ABN Helper</string>
  <key>CFBundleExecutable</key><string>abn-helper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>NSRemovableVolumesUsageDescription</key><string>ABN and its files are on the external SSD.</string>
</dict></plist>
EOF
  codesign --force --sign - "$HELPER"
}

write_plist() {
  mkdir -p "$AGENT_DIR" "$AGENT_LOG_DIR"
  cat >"$AGENT_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${HELPER}/Contents/MacOS/abn-helper</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>WorkingDirectory</key>
  <string>${SUPPORT}</string>
  <key>StandardOutPath</key>
  <string>${AGENT_LOG_DIR}/login.log</string>
  <key>StandardErrorPath</key>
  <string>${AGENT_LOG_DIR}/login.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/opt/homebrew/opt/postgresql@18/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
</dict>
</plist>
EOF
}

cmd_install() {
  wait_for_ssd
  ensure_dirs
  build_helper
  write_plist
  if [[ "${ABN_MAC_SKIP_LAUNCHCTL:-}" == 1 ]]; then
    say "Wrote $AGENT_PLIST (launchctl skipped)."
    return 0
  fi
  launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$AGENT_PLIST"
  say "ABN will start when you log in. If macOS asks to use the external disk, click Allow."
}

cmd_uninstall() {
  if [[ "${ABN_MAC_SKIP_LAUNCHCTL:-}" != 1 ]]; then
    launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
  fi
  rm -f "$AGENT_PLIST"
  rm -rf "$HELPER"
  say "Login start removed."
}

cmd_supervise() {
  cmd_start
  while true; do
    sleep 15
    [[ -f "$RUN/stopped" ]] && continue
    trim_logs
    ours web "next" || start_web || true
    worker_running || start_worker
    ollama_up || start_ollama
    if [[ -f "$VALHALLA_CONFIG" ]] && [[ -z "$(port_pid "$VALHALLA_PORT")" ]]; then
      start_valhalla
    fi
  done
}

usage() {
  cat <<EOF
ABN on this Mac
  $0 start | stop | restart | status | logs
  $0 install     start ABN at login
  $0 uninstall   stop starting at login
  $0 demo start | demo stop
EOF
}

main() {
  local cmd="${1:-}"
  case "$cmd" in
    start) cmd_start ;;
    stop) cmd_stop ;;
    restart) cmd_stop; cmd_start ;;
    status) cmd_status ;;
    logs) cmd_logs ;;
    install) cmd_install ;;
    uninstall) cmd_uninstall ;;
    supervise) cmd_supervise ;;
    demo)
      case "${2:-}" in
        start) cmd_demo_start ;;
        stop) cmd_demo_stop ;;
        *) usage; exit 1 ;;
      esac
      ;;
    ""|-h|--help) usage ;;
    *) usage; exit 1 ;;
  esac
}

main "$@"
