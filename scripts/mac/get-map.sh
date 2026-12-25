#!/usr/bin/env bash
# Cut a US (lower 48) Protomaps basemap onto the SSD. Never downloads the 140 GB planet file.
# Tools, temp files, glyphs, sprites, and the result stay under /Volumes/ssd.
#
#   ./scripts/mac/get-map.sh --dry-run   # print extract sizes for zoom 12–15
#   ./scripts/mac/get-map.sh --dev       # small Chicago extract for local development
#   ./scripts/mac/get-map.sh             # full US extract (you run this; it is several GB)
set -euo pipefail

SSD="${ABN_SSD:-/Volumes/ssd}"
MAP_ROOT="$SSD/apps-data/map"
TOOLS="$MAP_ROOT/tools"
TMP="$MAP_ROOT/tmp"
ASSETS="$MAP_ROOT/assets"
OUT="${ABN_MAP_FILE:-$MAP_ROOT/us.pmtiles}"
SRC="${ABN_MAP_SOURCE:-https://build.protomaps.com/20261224.pmtiles}"
BBOX="-125,24,-66.5,49.6"
# z14 keeps highways, towns, and street geometry; MapLibre overzooms past 14. z15 is ~19 GB.
MAXZOOM="${ABN_MAP_MAXZOOM:-14}"
PMTILES_VER="1.31.2"
CHICAGO_BBOX="-88.3,41.4,-87.3,42.3"
DEV_OUT="$MAP_ROOT/dev/chicago.pmtiles"
THREADS="${ABN_MAP_THREADS:-2}"

die() { echo "error: $*" >&2; exit 1; }

need_ssd() {
  [[ -d "$SSD" ]] || die "$SSD is not mounted"
  case "$MAP_ROOT" in
    "$SSD"/*) ;;
    *) die "map files must live under $SSD" ;;
  esac
}

on_ssd() {
  local p="$1"
  case "$p" in
    "$SSD"/*) ;;
    *) die "$p is not on $SSD" ;;
  esac
}

pmtiles_asset() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  [[ "$os" == "Darwin" ]] || die "this script is for macOS"
  case "$arch" in
    arm64) echo "go-pmtiles-${PMTILES_VER}_Darwin_arm64.zip" ;;
    x86_64) echo "go-pmtiles-${PMTILES_VER}_Darwin_x86_64.zip" ;;
    *) die "unsupported architecture $arch" ;;
  esac
}

ensure_pmtiles() {
  local bin="$TOOLS/pmtiles"
  if [[ -x "$bin" ]] && "$bin" version 2>/dev/null | grep -q "$PMTILES_VER"; then
    return
  fi
  mkdir -p "$TOOLS" "$TMP"
  local zip="$TMP/$(pmtiles_asset)"
  echo "Downloading go-pmtiles $PMTILES_VER to $TOOLS ..."
  curl -fL --retry 3 -C - -o "$zip" \
    "https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VER}/$(pmtiles_asset)"
  unzip -o -d "$TMP/pmtiles-unpack" "$zip"
  mv -f "$TMP/pmtiles-unpack/pmtiles" "$bin"
  chmod +x "$bin"
  rm -rf "$TMP/pmtiles-unpack" "$zip"
}

ensure_assets() {
  if [[ -f "$ASSETS/fonts/Noto Sans Regular/0-255.pbf" && -f "$ASSETS/sprites/v4/dark.json" && -f "$ASSETS/sprites/v4/light.json" ]]; then
    return
  fi
  mkdir -p "$TMP" "$ASSETS"
  local zip="$TMP/basemaps-assets.zip"
  echo "Downloading Protomaps fonts and sprites to $ASSETS ..."
  curl -fL --retry 3 -C - -o "$zip" \
    "https://codeload.github.com/protomaps/basemaps-assets/zip/refs/heads/main"
  rm -rf "$TMP/basemaps-assets"
  mkdir -p "$TMP/basemaps-assets"
  unzip -q -o "$zip" -d "$TMP/basemaps-assets"
  local src
  src="$(echo "$TMP"/basemaps-assets/basemaps-assets-*)"
  [[ -d "$src/fonts" && -d "$src/sprites" ]] || die "basemaps-assets zip is missing fonts or sprites"
  local stage="$TMP/assets-stage"
  rm -rf "$stage"
  mkdir -p "$stage"
  cp -R "$src/fonts" "$stage/fonts"
  cp -R "$src/sprites" "$stage/sprites"
  [[ -f "$src/fonts/OFL.txt" ]] && cp "$src/fonts/OFL.txt" "$stage/OFL.txt"
  rm -rf "$ASSETS/fonts" "$ASSETS/sprites"
  mv "$stage/fonts" "$ASSETS/fonts"
  mv "$stage/sprites" "$ASSETS/sprites"
  [[ -f "$stage/OFL.txt" ]] && mv "$stage/OFL.txt" "$ASSETS/OFL.txt"
  rm -rf "$stage" "$TMP/basemaps-assets" "$zip"
}

cleanup_tmp() {
  mkdir -p "$TMP"
  # Incomplete extracts cannot be resumed; drop them so a re-run starts clean.
  rm -f "$TMP"/*.partial "$TMP"/dry-*.pmtiles "$TMP"/chicago.pmtiles.partial "$TMP"/us.pmtiles.partial
}

extract_to() {
  local dest="$1" bbox="$2" zoom="$3"
  on_ssd "$dest"
  mkdir -p "$(dirname "$dest")" "$TMP"
  local partial="$TMP/$(basename "$dest").partial"
  rm -f "$partial"
  echo "Extracting $SRC bbox=$bbox maxzoom=$zoom -> $dest"
  "$TOOLS/pmtiles" extract "$SRC" "$partial" --bbox="$bbox" --maxzoom="$zoom" --download-threads="$THREADS"
  "$TOOLS/pmtiles" verify "$partial"
  mv -f "$partial" "$dest"
  echo "Wrote $dest ($(du -h "$dest" | awk '{print $1}'))"
}

dry_run() {
  ensure_pmtiles
  echo "Dry-run sizes for lower-48 bbox $BBOX from $SRC"
  echo "(archive size is the file you keep; transfer is a bit larger because of overfetch)"
  local z
  for z in 12 13 14 15; do
    echo "-------- maxzoom $z --------"
    "$TOOLS/pmtiles" extract "$SRC" "$TMP/dry-z${z}.pmtiles" --bbox="$BBOX" --maxzoom="$z" --dry-run
  done
  rm -f "$TMP"/dry-*.pmtiles
}

usage() {
  cat <<EOF
Usage: $0 [--dry-run] [--dev]
  --dry-run  compare US extract sizes for max zoom 12, 13, 14, 15
  --dev      write a Chicago extract to $DEV_OUT (does not download the US file)
  (no args)  write the US extract to \$ABN_MAP_FILE or $MAP_ROOT/us.pmtiles
EOF
}

need_ssd
mkdir -p "$MAP_ROOT" "$TOOLS" "$TMP" "$MAP_ROOT/dev"
on_ssd "$OUT"
cleanup_tmp

mode="us"
case "${1:-}" in
  --dry-run) mode="dry" ;;
  --dev) mode="dev" ;;
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) usage; exit 1 ;;
esac

if [[ "$mode" == "dry" ]]; then
  dry_run
  exit 0
fi

ensure_pmtiles
ensure_assets

if [[ "$mode" == "dev" ]]; then
  extract_to "$DEV_OUT" "$CHICAGO_BBOX" "$MAXZOOM"
  echo "Dev extract ready. Point the app at it with:"
  echo "  ABN_MAP_FILE=$DEV_OUT"
  exit 0
fi

extract_to "$OUT" "$BBOX" "$MAXZOOM"
echo "US map ready at $OUT"
