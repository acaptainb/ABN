"""Makes us_states.json.gz from the Census Bureau's state borders (public domain). Only needed again if a newer map is wanted:

  https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_state_500k.zip   → unzip, then
  python -m ingest.borders.build path/to/cb_2024_us_state_500k
"""
from __future__ import annotations

import gzip
import json
import struct
import sys
from pathlib import Path

import shapely
from shapely.geometry import Polygon

OUT = Path(__file__).with_name("us_states.json.gz")
SKIP = {"AK", "HI", "PR", "GU", "VI", "AS", "MP"}      # not part of IFTA and not reachable by the fleet
STEP = 0.0008                # degrees, about 250 ft: far less than the width of the mistakes GPS makes near a border


def names(dbf: bytes) -> list[str]:
    """The STUSPS column (IL, IN, …) of every record."""
    count, head, size = struct.unpack("<IHH", dbf[4:12])
    at, fields = 1, {}
    for i in range(32, head - 1, 32):
        name, length = dbf[i:i + 11].split(b"\0")[0].decode(), dbf[i + 16]
        fields[name] = (at, length)
        at += length
    a, n = fields["STUSPS"]
    return [dbf[head + r * size + a:head + r * size + a + n].decode().strip() for r in range(count)]


def shapes(shp: bytes) -> list:
    out, i = [], 100
    while i < len(shp):
        words = struct.unpack(">i", shp[i + 4:i + 8])[0]
        rec = shp[i + 8:i + 8 + words * 2]
        parts, points = struct.unpack("<ii", rec[36:44])
        starts = [*struct.unpack(f"<{parts}i", rec[44:44 + 4 * parts]), points]
        xy = struct.unpack(f"<{points * 2}d", rec[44 + 4 * parts:44 + 4 * parts + 16 * points])
        rings = [[(xy[2 * k], xy[2 * k + 1]) for k in range(a, b)] for a, b in zip(starts, starts[1:])]
        # even–odd: holes (there are hardly any between states) cancel out whatever their direction
        shape = shapely.Polygon()
        for r in rings:
            shape = shape.symmetric_difference(Polygon(r).buffer(0))
        out.append(shape)
        i += 8 + words * 2
    return out


def main(base: str) -> None:
    codes, geoms = names(Path(base + ".dbf").read_bytes()), shapes(Path(base + ".shp").read_bytes())
    keep = sorted((c, g) for c, g in zip(codes, geoms) if c not in SKIP)
    # simplified together, so neighbours keep sharing the very same border: no gaps, no overlaps
    simple = shapely.set_precision(shapely.coverage_simplify([g for _, g in keep], STEP), 0.00001)
    with gzip.GzipFile(OUT, "wb", mtime=0) as f:
        f.write(json.dumps({c: shapely.to_geojson(g) for (c, _), g in zip(keep, simple)}).encode())
    print(len(keep), "states,", OUT.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main(sys.argv[1])
