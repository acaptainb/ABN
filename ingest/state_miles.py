"""Miles driven in each state, from GPS positions (for IFTA).

Between two positions the truck is taken to have driven a straight line; where that line crosses a state border it is cut there.
With a position every few minutes this comes out 1–3 % short of the road. When the tracker also sends the odometer, each day is
scaled to what the odometer says, so the total is right and GPS only decides how it is divided between the states.
"""
from __future__ import annotations

import gzip
import json
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from functools import lru_cache
from math import asin, cos, radians, sin, sqrt
from pathlib import Path

import shapely

NOISE = 0.1                # miles: a parked truck's position wanders a little; wait until it has really moved
TOO_FAST = 100             # mph: no truck did this, so one of the two positions is wrong
GAP = timedelta(minutes=30)      # longer without a signal: the straight line is a guess
LOST = timedelta(hours=24)       # longer than this: not one trip any more
NEAR = 0.05                # degrees (about 3 miles): bridges and coast roads just outside the simplified border
OUTSIDE = "ZZ"


@lru_cache(maxsize=1)
def borders():
    raw = json.loads(gzip.decompress((Path(__file__).parent / "borders" / "us_states.json.gz").read_bytes()))
    codes, shapes = list(raw), [shapely.from_geojson(g) for g in raw.values()]
    for g in shapes:
        shapely.prepare(g)
    return codes, shapes, shapely.STRtree(shapes)


def miles(a: tuple[float, float], b: tuple[float, float]) -> float:
    """(lat, lon) to (lat, lon)"""
    la, lo, lb, lp = map(radians, (*a, *b))
    h = sin((lb - la) / 2) ** 2 + cos(la) * cos(lb) * sin((lp - lo) / 2) ** 2
    return 2 * 3958.8 * asin(sqrt(h))


def states_of(points: list[tuple[float, float]]) -> list[str]:
    codes, _, tree = borders()
    xy = shapely.points([(lon, lat) for lat, lon in points])
    out = [OUTSIDE] * len(points)
    at, which = tree.query(xy, predicate="intersects")
    for i, s in zip(at, which):
        out[i] = codes[s]
    lost = [i for i, s in enumerate(out) if s == OUTSIDE]
    if lost:
        at, which = tree.query_nearest(xy[lost], max_distance=NEAR, all_matches=False)
        for i, s in zip(at, which):
            out[lost[i]] = codes[s]
    return out


def split(a: tuple[float, float], b: tuple[float, float]) -> dict[str, float]:
    """Share of the straight line from a to b in each state; adds up to 1."""
    codes, shapes, tree = borders()
    line = shapely.LineString([(a[1], a[0]), (b[1], b[0])])
    part = {codes[i]: line.intersection(shapes[i]).length for i in tree.query(line, predicate="intersects")}
    part = {s: x for s, x in part.items() if x > 0}
    known = sum(part.values())
    if not known:
        return {states_of([a])[0]: 1.0}
    if line.length - known > line.length * 0.5 and line.length > NEAR:       # mostly abroad or at sea: say so
        part[OUTSIDE] = line.length - known
        known = line.length
    return {s: x / known for s, x in part.items()}


def day_miles(points: list[dict], zone, first: date, last: date) -> dict[date, dict[str, list[float]]]:
    """points: ts, lat, lon, odometer, oldest first; they should reach a little past `last`. → day → state → [miles, of which during a gap]"""
    out: dict[date, dict[str, list[float]]] = defaultdict(lambda: defaultdict(lambda: [0.0, 0.0]))
    if not points:
        return out
    where = [(float(p["lat"]), float(p["lon"])) for p in points]
    state = states_of(where)
    a, bad, seen = 0, 0, points[0]["ts"]               # a: where the truck last was for sure; seen: until when
    for b in range(1, len(points)):
        far = miles(where[a], where[b])
        if far < NOISE:
            seen, bad = points[b]["ts"], 0
            continue
        took = points[b]["ts"] - seen
        if took > LOST:
            a, bad, seen = b, 0, points[b]["ts"]
            continue
        if far / max(took.total_seconds() / 3600, 1 / 120) > TOO_FAST:
            bad += 1
            if bad >= 3:                                   # three in a row over there: it was the old position that was wrong
                a, bad, seen = b, 0, points[b]["ts"]
            continue
        day = seen.astimezone(zone).date()
        if first <= day <= last:
            gap = took > GAP
            for s, share in ({state[a]: 1.0} if state[a] == state[b] else split(where[a], where[b])).items():
                out[day][s][0] += far * share
                out[day][s][1] += far * share * gap
        a, bad, seen = b, 0, points[b]["ts"]
    _scale_to_odometer(out, points, zone)
    return out


def _scale_to_odometer(days: dict, points: list[dict], zone) -> None:
    readings: dict[date, list[float]] = defaultdict(list)
    for p in points:
        if p.get("odometer"):
            readings[p["ts"].astimezone(zone).date()].append(float(p["odometer"]))
    ordered = sorted(readings)
    for day, states in days.items():
        total = sum(m for m, _ in states.values())
        if day not in readings or total < 20:
            continue
        later = next((d for d in ordered if d > day), None)
        end = readings[later][0] if later and later - day == timedelta(days=1) else readings[day][-1]
        ratio = (end - readings[day][0]) / total
        if 0.97 <= ratio <= 1.35:                          # roads are longer than straight lines; anything else is a broken or reset odometer
            for x in states.values():
                x[0], x[1] = x[0] * ratio, x[1] * ratio


def run(conn) -> dict:
    """Works out again every truck and day that got new positions (worker, per company)."""
    from .reports import local_tz
    zone = local_tz(conn)
    done = conn.execute("select last_id from gps_state_progress").fetchone()
    since = max((done["last_id"] if done else 0) - 500, 0)            # a few again: positions can be saved slightly out of order
    newest = conn.execute("select max(id) m from gps_positions").fetchone()["m"]
    if not newest or (done and newest <= done["last_id"]):
        return {}
    todo: dict[int, set[date]] = defaultdict(set)
    for r in conn.execute("select distinct truck_id, (ts at time zone %s)::date as day from gps_positions where id > %s and id <= %s and truck_id is not null", (zone.key, since, newest)):
        todo[r["truck_id"]] |= {r["day"], r["day"] - timedelta(days=1)}          # yesterday's last leg may end in today's first position
    n = 0
    for truck, days in todo.items():
        for first, last in _stretches(sorted(days)):
            start = datetime.combine(first, time(), zone)
            points = conn.execute("select ts, lat, lon, odometer from gps_positions where truck_id = %s and ts >= %s and ts < %s order by ts",
                                  (truck, start, datetime.combine(last + timedelta(days=2), time(), zone))).fetchall()
            got = day_miles(points, zone, first, last)
            for i in range((last - first).days + 1):
                day = first + timedelta(days=i)
                rows = [{"state": s, "miles": m, "gap": g} for s, (m, g) in got.get(day, {}).items()]
                conn.execute("select app.save_gps_miles(%s, %s, %s)", (truck, day, json.dumps(rows)))
                n += bool(rows)
            conn.commit()
    conn.execute("select app.save_gps_progress(%s)", (newest,))
    conn.commit()
    return {"truck_days": n}


def _stretches(days: list[date], most: int = 31) -> list[tuple[date, date]]:
    """Runs of days next to each other, at most a month at a time."""
    out: list[tuple[date, date]] = []
    for d in days:
        if out and d - out[-1][1] == timedelta(days=1) and (d - out[-1][0]).days < most:
            out[-1] = (out[-1][0], d)
        else:
            out.append((d, d))
    return out
