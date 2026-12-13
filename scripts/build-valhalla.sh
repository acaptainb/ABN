#!/usr/bin/env bash
set -euo pipefail

# Build Valhalla Lite 48-state truck routing tiles once, then clean up .osm.pbf files.
# Usage: ./scripts/build-valhalla.sh [/path/to/us-latest.osm.pbf]

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VALHALLA_DIR="$ROOT/docker/valhalla"
CUSTOM_DIR="$VALHALLA_DIR/custom_files"
RAW_PBF="${1:-$CUSTOM_DIR/us-latest.osm.pbf}"
FILTERED_PBF="$CUSTOM_DIR/us-trucks.osm.pbf"

command -v osmium >/dev/null 2>&1 || {
  echo "error: osmium-tool is required (macOS: brew install osmium-tool; Debian/Ubuntu: apt install osmium-tool)" >&2
  exit 1
}
command -v docker >/dev/null 2>&1 || {
  echo "error: docker is required" >&2
  exit 1
}

mkdir -p "$CUSTOM_DIR"

if [ ! -f "$RAW_PBF" ]; then
  echo "Downloading Geofabrik us-latest.osm.pbf to $RAW_PBF ..."
  curl -fL --progress-bar "https://download.geofabrik.de/north-america/us-latest.osm.pbf" -o "$RAW_PBF"
fi

echo "Filtering highway network & turn restrictions with osmium ..."
osmium tags-filter "$RAW_PBF" \
  w/highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link,tertiary,tertiary_link,unclassified,service \
  r/type=restriction \
  -o "$FILTERED_PBF" --overwrite

echo "Building valhalla_tiles.tar (4 threads, no 3g cap during one-time build) ..."
docker run --rm \
  -v "$CUSTOM_DIR:/custom_files" \
  -e server_threads=4 \
  -e use_tiles_ignore_pbf=False \
  -e serve_tiles=False \
  -e build_tar=True \
  -e build_elevation=False \
  -e build_transit=False \
  -e build_admins=False \
  -e build_time_zones=False \
  ghcr.io/valhalla/valhalla-scripted:latest

echo "Cleaning up .osm.pbf intermediates to save disk space ..."
rm -f "$FILTERED_PBF"
if [ -z "${1:-}" ]; then
  rm -f "$RAW_PBF"
fi

echo "Done! Start steady-state Valhalla Lite (mem_limit: 3g, server_threads=1):"
echo "  cd \"$VALHALLA_DIR\" && docker compose up -d"
