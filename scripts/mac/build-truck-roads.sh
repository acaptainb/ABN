#!/usr/bin/env bash
# Build the US truck-road map that ABN asks for routes and miles (Valhalla, run natively, no Docker).
# Everything stays on the SSD. Run it again a few times a year for newer roads; the old map keeps working until the new one is ready.
#   ./scripts/mac/build-truck-roads.sh
set -euo pipefail

HOME_DIR="${ABN_ROADS_DIR:-/Volumes/ssd/apps-data/valhalla}"
URL="https://download.geofabrik.de/north-america/us-latest.osm.pbf"
THREADS="${ABN_ROADS_THREADS:-8}"          # leaves 4 of the M6's 12 cores for ABN
OSMIUM="$HOME_DIR/tools/osmium/bin/osmium"
PY="$HOME_DIR/venv/bin/python"
BIN="$(echo "$HOME_DIR"/venv/lib/python3.*/site-packages/valhalla/bin)"
RAW="$HOME_DIR/downloads/us-latest.osm.pbf"
ROADS="$HOME_DIR/tmp/us-trucks.osm.pbf"
NEW="$HOME_DIR/tiles-new"

[[ -x "$OSMIUM" && -x "$PY" && -x "$BIN/valhalla_build_tiles" ]] || { echo "The map tools are missing in $HOME_DIR" >&2; exit 1; }
mkdir -p "$HOME_DIR/downloads" "$HOME_DIR/tmp"
export TMPDIR="$HOME_DIR/tmp"

echo "1/4 Checking the download"
want="$(curl -fsSL "$URL.md5" | cut -d' ' -f1)"
if [[ ! -f "$RAW" || "$(md5 -q "$RAW")" != "$want" ]]; then
  curl -fL --retry 5 -C - "$URL" -o "$RAW" || { rm -f "$RAW"; curl -fL --retry 5 "$URL" -o "$RAW"; }
  [[ "$(md5 -q "$RAW")" == "$want" ]] || { echo "The download is damaged. Delete $RAW and run this again." >&2; exit 1; }
fi

echo "2/4 Keeping only roads a truck can use"
"$OSMIUM" tags-filter "$RAW" \
  w/highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link,tertiary,tertiary_link,unclassified,residential,service \
  r/type=restriction -o "$ROADS" --overwrite

echo "3/4 Building the road network (the long part)"
rm -rf "$NEW" && mkdir -p "$NEW"
make_config() {   # $1 = tile folder, $2 = tar, $3 = output
  "$PY" -W ignore -m valhalla.valhalla_build_config \
    --mjolnir-tile-dir "$1" --mjolnir-tile-extract "$2" --mjolnir-concurrency "$THREADS" \
    --mjolnir-include-bicycle False --mjolnir-include-pedestrian False \
    --mjolnir-admin "" --mjolnir-timezone "" --mjolnir-transit-dir "" --additional-data-elevation "" \
    --httpd-service-listen "tcp://127.0.0.1:8002" --mjolnir-max-cache-size 1073741824 > "$3"
}
make_config "$NEW" "$HOME_DIR/roads-new.tar" "$HOME_DIR/build.json"
"$BIN/valhalla_build_tiles" -c "$HOME_DIR/build.json" -j "$THREADS" "$ROADS"

echo "4/4 Packing it into one fast file"
"$PY" -W ignore -m valhalla.valhalla_build_extract -c "$HOME_DIR/build.json" -v --overwrite
[[ "$(stat -f%z "$HOME_DIR/roads-new.tar")" -gt 1000000000 ]] || { echo "The new map is too small to be the whole US; keeping the old one." >&2; exit 1; }
mv "$HOME_DIR/roads-new.tar" "$HOME_DIR/roads.tar"
make_config "" "$HOME_DIR/roads.tar" "$HOME_DIR/valhalla.json"
rm -rf "$NEW" "$ROADS"
echo "Done: $HOME_DIR/roads.tar"
