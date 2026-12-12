"""DEMO ONLY — fake truck movement so the live map and on-time engine can be shown and tested.

Runs only inside the worker when the database is abn_demo and marked demo. Moves each truck
on an active load toward its next stop, waits there, then heads to the next one.
ABN_DEMO_GPS_SPEED speeds time up (default 1 = real time, 60 mph).
"""
from __future__ import annotations

import math
import os
import random
from datetime import datetime, timezone

from .db import connect

DWELL_MIN = 90  # simulated minutes spent loading/unloading


def miles(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 3958.8 * math.asin(math.sqrt(h))


def toward(a, b, dist):
    total = miles(a, b)
    if total <= dist or total == 0:
        return b, total
    f = dist / total
    return (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f), total


def heading(a, b):
    return (math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) + 360) % 360


def step() -> dict:
    speed = float(os.environ.get("ABN_DEMO_GPS_SPEED", "1"))
    now = datetime.now(timezone.utc)
    moved = 0
    from .worker import automation_users
    users = automation_users()
    if not users:
        return {"skipped": "no owner account"}
    with connect(users[0]) as c:
        c.autocommit = True
        if not c.execute("select app.is_demo() d").fetchone()["d"]:
            return {"skipped": "not the demo database"}
        trucks = c.execute("""
            select t.id, coalesce(t.gps_device_id, t.eld_device_id) dev, lp.lat, lp.lon, lp.ts, lp.odometer,
                   l.id load_id, l.dispatch_status
              from trucks t
              join lateral (select lat, lon, ts, odometer from gps_positions where truck_id = t.id order by ts desc limit 1) lp on true
              left join lateral (select id, dispatch_status from loads where truck_id = t.id
                                   and dispatch_status in ('dispatched','in_transit','at_pickup','picked_up','at_delivery','delivered')
                                 order by pu_date limit 1) l on true
             where t.active and coalesce(t.gps_device_id, t.eld_device_id) is not null""").fetchall()
        for t in trucks:
            pos = (float(t["lat"]), float(t["lon"]))
            dt = min(max((now - t["ts"]).total_seconds(), 0), 120) * speed      # simulated seconds since last fix
            odo = float(t["odometer"] or 400000 + t["id"] * 1371)
            target, spd = None, 0.0
            if t["load_id"]:
                stops = c.execute("select seq, kind, lat, lon, arrived_at, departed_at from load_stops where load_id = %s and lat is not null order by seq",
                                  (t["load_id"],)).fetchall()
                nxt = next((s for s in stops if s["departed_at"] is None), None)
                if nxt and nxt["arrived_at"] is None:
                    target = (float(nxt["lat"]), float(nxt["lon"]))
                elif nxt and nxt["arrived_at"] is not None:
                    waited = (now - nxt["arrived_at"]).total_seconds() * speed / 60
                    if waited > DWELL_MIN:   # done loading/unloading: head for the next stop, or drive off after the last one
                        later = [s for s in stops if s["seq"] > nxt["seq"]]
                        target = (float(later[0]["lat"]), float(later[0]["lon"])) if later else (pos[0] + 0.05, pos[1] + 0.05)
            if target:
                dist = 60 * dt / 3600
                new, left = toward(pos, target, dist)
                jitter = 0 if left <= dist else 0.002
                new = (new[0] + random.uniform(-jitter, jitter), new[1] + random.uniform(-jitter, jitter))
                spd = 0.0 if left <= dist else random.uniform(56, 65)
                odo += miles(pos, new) * 1.2
                hdg = heading(pos, target)
            else:
                new, hdg = pos, 0.0
                if (now - t["ts"]).total_seconds() < 300:    # parked: a fix every 5 minutes is enough
                    continue
            c.execute("select app.ingest_gps(%s::text, %s::timestamptz, %s::numeric, %s::numeric, %s::numeric, %s::numeric, %s::numeric, 'other'::text)",
                      (t["dev"], now, round(new[0], 6), round(new[1], 6), round(spd, 1), round(hdg, 1), round(odo, 1)))
            moved += 1
    return {"positions": moved}
