"""Read a company's Samsara account into ABN. GET only. The token is never logged or stored again.

One worker round stays under about 8 seconds, so a slow Samsara cannot hold up the other jobs.
"""
from __future__ import annotations

import json
import math
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, time as time_of_day, timedelta, timezone

from .common import CENTRAL

_secret = ""
BUDGET_S = 8.0
HTTP_S = 4.0
MOVING_MPH = 5.0
MAX_MPH = 120.0
FUTURE_S = 120
M_TO_MI = 1 / 1609.344
PAGE = 100

# stream feeds keep a cursor between rounds; the others are lists we page through
STREAMS = {"gps", "faults", "dvirs", "defects", "work_orders"}
PACE = {
    "vehicles": 15 * 60, "drivers": 15 * 60, "assignments": 15 * 60,
    "gps": 15, "faults": 60, "dvirs": 5 * 60, "defects": 5 * 60,
    "schedules": 30 * 60, "work_orders": 30 * 60, "hos": 5 * 60,
}
ORDER = ["vehicles", "drivers", "assignments", "gps", "faults", "dvirs", "defects", "hos", "schedules", "work_orders"]
NO_ACCESS = "Not in your Samsara plan, or the token doesn't allow it"
KINDS = {"preTrip": "pre_trip", "postTrip": "post_trip", "mechanic": "mechanic", "unspecified": "unspecified"}
BY_HAND = ("chosen by hand", "unmatched by hand")
# these drop or leave unlinked what belongs to a truck or driver that is not confirmed yet, so a new match reads them again
FOLLOW = {"gps", "faults", "dvirs", "defects", "hos", "schedules", "work_orders"}
CLOSED = {"Closed", "Completed", "Cancelled"}


class ApiError(Exception):
    def __init__(self, kind: str, message: str):
        self.kind = kind
        super().__init__(message)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ApiError("outage", "Samsara address is not allowed")


_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def scrub(text, token: str = "") -> str:
    out = str(text or "")
    if token:
        out = out.replace(token, "[redacted]")
    return re.sub(r"Bearer\s+\S+", "Bearer [redacted]", out)[:180]


def base_url(demo: bool) -> str | None:
    """https anywhere, or http on this machine. A demo database never calls the real Samsara."""
    raw = (os.environ.get("ABN_SAMSARA_URL") or "").strip().rstrip("/")
    if not raw:
        raw = "" if demo else "https://api.samsara.com"
    if not raw:
        return None
    here = re.fullmatch(r"http://127\.0\.0\.1(:\d+)?", raw)
    if not (raw.startswith("https://") or here):
        raise ApiError("outage", "Samsara address is not allowed")
    if demo and not here:
        return None
    return raw


def save(conn) -> None:
    conn.commit()


def undo(conn) -> None:
    conn.rollback()


def metres_to_miles(metres) -> float | None:
    try:
        miles = float(metres) * M_TO_MI
    except (TypeError, ValueError):
        return None
    if miles < 0 or miles > 2_000_000:
        return None
    return round(miles, 1)


def _miles(a_lat, a_lon, b_lat, b_lon) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a_lat, a_lon, b_lat, b_lon))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 3958.8 * math.asin(min(1.0, math.sqrt(h)))


def _norm_unit(value) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip()).casefold()


def _norm_vin(value) -> str:
    vin = re.sub(r"[^A-Za-z0-9]", "", str(value or "")).upper()
    return vin if len(vin) >= 11 else ""


def _norm_plate(value) -> str:
    return re.sub(r"[^A-Za-z0-9]", "", str(value or "")).upper()


def _when(value):
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def _as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def _decided(row) -> bool:
    return bool(row) and (row["match"] in ("confirmed", "ignored") or row.get("match_reason") in BY_HAND)


def decide_vehicle(existing, name, vin, plate, trucks, taken) -> tuple | None:
    """None means a person already decided and the worker must leave the match alone."""
    if _decided(existing):
        return None
    vin_n, unit_n, plate_n = _norm_vin(vin), _norm_unit(name), _norm_plate(plate)
    by_vin = next((t for t in trucks if t["vin"] and t["vin"] == vin_n and t["id"] not in taken), None)
    if by_vin:
        return ("confirmed", by_vin["id"], "VIN")
    by_unit = next((t for t in trucks if unit_n and t["unit"] == unit_n and t["id"] not in taken), None)
    if by_unit:
        return ("suggested", by_unit["id"], "unit number")
    by_plate = next((t for t in trucks if plate_n and t["plate"] == plate_n and t["id"] not in taken), None)
    if by_plate:
        return ("suggested", by_plate["id"], "plate")
    return ("none", None, None)


def decide_driver(existing, name, people, taken) -> tuple | None:
    """A name only ever suggests. It never confirms, and it never overwrites a person's decision."""
    if _decided(existing):
        return None
    n = _norm_unit(name)
    hit = next((p for p in people if n and p["name"] == n and p["id"] not in taken), None)
    if hit:
        return ("suggested", hit["id"], "name")
    return ("none", None, None)


def _moving(p) -> bool:
    return float(p.get("speed") or 0) >= MOVING_MPH


def thin(points: list[dict]) -> list[dict]:
    """About one point per 30 seconds, both sides of a change between moving and stopped, and always the newest.

    The newest point is provisional: the next one replaces it while that still leaves no more than 30 seconds
    since the point before it.
    """
    kept: list[dict] = []
    for p in points:
        if kept and p["ts"] < kept[-1]["ts"]:
            continue
        if (len(kept) > 1 and _moving(kept[-2]) == _moving(kept[-1]) == _moving(p)
                and (p["ts"] - kept[-2]["ts"]).total_seconds() <= 30):
            kept[-1] = p
        else:
            kept.append(p)
    return kept


def possible(point, prev, now) -> bool:
    if point["ts"] > now + timedelta(seconds=FUTURE_S):
        return False
    if not (-90 <= point["lat"] <= 90 and -180 <= point["lon"] <= 180) or (point["lat"] == 0 and point["lon"] == 0):
        return False
    if point.get("speed") is not None and float(point["speed"]) > MAX_MPH:
        return False
    if prev is not None:
        dt = (point["ts"] - prev["ts"]).total_seconds()
        dist = _miles(float(prev["lat"]), float(prev["lon"]), point["lat"], point["lon"])
        if dt > 0 and dist / dt * 3600 > MAX_MPH:
            return False
    return True


def _odo_ok(new, prev):
    if new is None:
        return None
    if prev is not None and (new + 1 < float(prev) or new - float(prev) > 500):
        return None
    return new


class Client:
    """GET only. Retries a 429 only when Retry-After fits in the time this round has left."""

    def __init__(self, base: str, token: str, deadline: float):
        self.base = base
        self.token = token
        self.deadline = deadline

    def __repr__(self) -> str:
        return "SamsaraClient()"

    def get(self, path: str, query: dict | None = None, tries: int = 1) -> dict:
        left = self.deadline - time.monotonic()
        if left < 0.2:
            raise ApiError("outage", "Samsara took too long")
        q = urllib.parse.urlencode({k: v for k, v in (query or {}).items() if v is not None})
        url = self.base + path + ("?" + q if q else "")
        req = urllib.request.Request(url, method="GET", headers={"Authorization": "Bearer " + self.token, "Accept": "application/json"})
        try:
            with _opener.open(req, timeout=min(HTTP_S, left)) as resp:
                if not resp.geturl().startswith(self.base):
                    raise ApiError("outage", "Samsara address is not allowed")
                raw = resp.read()
                return json.loads(raw) if raw else {}
        except ApiError:
            raise
        except urllib.error.HTTPError as e:
            return self._http(e, path, query, tries)
        except (TimeoutError, socket.timeout, urllib.error.URLError):
            raise ApiError("outage", "Samsara took too long") from None
        except Exception as e:
            raise ApiError("outage", scrub(e, self.token) or "Samsara is not answering") from None

    def _http(self, err, path, query, tries) -> dict:
        status = err.code
        message = _error_message(err)
        if status == 429 and tries > 0:
            try:
                wait = float(err.headers.get("Retry-After") or 1)
            except (TypeError, ValueError):
                wait = 1.0
            if wait >= 0 and time.monotonic() + wait < self.deadline:
                time.sleep(wait)
                return self.get(path, query, tries - 1)
            raise ApiError("outage", "Samsara asked us to wait")
        if status == 401:
            raise ApiError("refused", "Samsara refused the token")
        if status in (400, 404, 422) and "cursor" in message.lower():
            raise ApiError("cursor", "Samsara cursor expired")
        if 400 <= status < 500:
            raise ApiError("no_access", f"{NO_ACCESS} (Samsara answered {status})")
        if status >= 500 and tries > 0 and time.monotonic() + 0.4 < self.deadline:
            time.sleep(0.4)
            return self.get(path, query, tries - 1)
        raise ApiError("outage", "Samsara is not answering")


def _feed_row(conn, account_id, feed):
    return conn.execute("select * from samsara_feeds where account_id = %s and feed = %s", (account_id, feed)).fetchone()


def _due(row, feed, now) -> bool:
    if row is None or row["last_run_at"] is None:
        return True
    age = (now - row["last_run_at"]).total_seconds()
    if row["status"] == "no_access":
        return age >= 86400
    if row["status"] == "error":
        return age >= max(PACE[feed], 30)
    if feed not in STREAMS and row["cursor"]:
        return True
    return age >= PACE[feed]


def _write_feed(conn, account_id, feed, cursor, status, error, items, again=False):
    # again: this page is saved, but the feed is not caught up, so the next round continues
    conn.execute("""
        insert into samsara_feeds (account_id, feed, cursor, status, last_run_at, last_ok_at, last_error, items)
        values (%s, %s, %s, %s, now(), case when %s then now() else null end, %s, %s)
        on conflict (account_id, feed) do update set
          cursor = excluded.cursor, status = excluded.status,
          last_run_at = case when %s then now() - interval '100 years' else now() end,
          last_ok_at = case when excluded.status = 'ok' and not %s then now() else samsara_feeds.last_ok_at end,
          last_error = excluded.last_error,
          items = samsara_feeds.items + excluded.items""",
                 (account_id, feed, cursor, status, status == "ok" and not again, error, items, again, again))


def _error_message(err) -> str:
    """The words Samsara sent. The caller must not store this: a bad gateway can echo the token."""
    try:
        raw = err.read().decode("utf-8", "replace")
        return str((json.loads(raw) if raw else {}).get("message") or "")
    except Exception:
        return ""


def _mark_error(conn, account_id, feed, err: ApiError, cursor):
    undo(conn)
    current = _feed_row(conn, account_id, feed)
    cursor = current["cursor"] if current else cursor
    status = "no_access" if err.kind == "no_access" else "error"
    message = str(err)
    _write_feed(conn, account_id, feed, cursor, status, message, 0)
    if feed == "gps":
        _write_feed(conn, account_id, "odometer", cursor, status, message, 0)
    save(conn)


def _get_page(client: Client, path, query, cursor):
    try:
        q = dict(query)
        if cursor:
            q["after"] = cursor
        return client.get(path, q), cursor
    except ApiError as e:
        if e.kind == "cursor" and cursor:
            return client.get(path, query), None
        raise


def _page(body) -> tuple[str | None, bool]:
    pag = body.get("pagination") or {}
    return pag.get("endCursor") or None, bool(pag.get("hasNextPage"))


def _org(conn):
    return conn.execute("select app.org_id() o").fetchone()["o"]


def _trucks(conn):
    out = []
    for r in conn.execute("select id, unit_no, vin, plate from trucks where active"):
        out.append({"id": r["id"], "unit": _norm_unit(r["unit_no"]), "vin": _norm_vin(r["vin"]), "plate": _norm_plate(r["plate"])})
    return out


def _people(conn):
    return [{"id": r["id"], "name": _norm_unit(r["full_name"])} for r in conn.execute("select id, full_name from people")]


def _confirmed(conn, account_id):
    return {r["samsara_id"]: r["truck_id"] for r in conn.execute(
        "select samsara_id, truck_id from samsara_vehicles where account_id = %s and match = 'confirmed'", (account_id,))}


def _confirmed_people(conn, account_id):
    return {_norm_unit(r["name"]): r["person_id"] for r in conn.execute(
        "select name, person_id from samsara_drivers where account_id = %s and match = 'confirmed' and person_id is not null", (account_id,))}


def pull_vehicles(conn, client, account_id, row):
    trucks, taken = _trucks(conn), set()
    existing = {r["samsara_id"]: r for r in conn.execute("select * from samsara_vehicles where account_id = %s", (account_id,))}
    for r in existing.values():
        if r["match"] == "confirmed" and r["truck_id"]:
            taken.add(r["truck_id"])
    cursor, n = (row or {}).get("cursor"), 0
    while True:
        if time.monotonic() > client.deadline:
            return n
        before = n
        body, cursor = _get_page(client, "/fleet/vehicles", {"limit": PAGE}, cursor)
        for v in body.get("data") or []:
            sid = str(v.get("id") or "")
            if not sid:
                continue
            choice = decide_vehicle(existing.get(sid), v.get("name"), v.get("vin"), v.get("licensePlate"), trucks, taken)
            year = None if v.get("year") in (None, "") else str(v.get("year"))
            if choice is None:
                conn.execute("""update samsara_vehicles set name=%s, vin=%s, plate=%s, make=%s, model=%s, year=%s, last_seen_at=now()
                                 where account_id=%s and samsara_id=%s""",
                             (v.get("name"), v.get("vin"), v.get("licensePlate"), v.get("make"), v.get("model"), year, account_id, sid))
            else:
                match, truck_id, reason = choice
                if match == "confirmed" and truck_id:
                    taken.add(truck_id)
                conn.execute("""insert into samsara_vehicles (account_id, samsara_id, name, vin, plate, make, model, year, truck_id, match, match_reason, last_seen_at)
                                values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s, now())
                                on conflict (account_id, samsara_id) do update set
                                  name=excluded.name, vin=excluded.vin, plate=excluded.plate, make=excluded.make, model=excluded.model, year=excluded.year,
                                  truck_id=excluded.truck_id, match=excluded.match, match_reason=excluded.match_reason, last_seen_at=now()
                                where samsara_vehicles.match not in ('confirmed','ignored') and coalesce(samsara_vehicles.match_reason, '') <> all(%s)""",
                             (account_id, sid, v.get("name"), v.get("vin"), v.get("licensePlate"), v.get("make"), v.get("model"), year, truck_id, match, reason, list(BY_HAND)))
            n += 1
        end, more = _page(body)
        cursor = end if more else None
        _write_feed(conn, account_id, "vehicles", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more:
            return n


def pull_drivers(conn, client, account_id, row):
    people, taken = _people(conn), set()
    existing = {r["samsara_id"]: r for r in conn.execute("select * from samsara_drivers where account_id = %s", (account_id,))}
    for r in existing.values():
        if r["match"] == "confirmed" and r["person_id"]:
            taken.add(r["person_id"])
    cursor, n = (row or {}).get("cursor"), 0
    while True:
        if time.monotonic() > client.deadline:
            return n
        before = n
        body, cursor = _get_page(client, "/fleet/drivers", {"limit": PAGE}, cursor)
        for d in body.get("data") or []:
            sid = str(d.get("id") or "")
            if not sid:
                continue
            active = d.get("driverActivationStatus") != "deactivated" and not d.get("isDeactivated")
            choice = decide_driver(existing.get(sid), d.get("name"), people, taken)
            if choice is None:
                conn.execute("update samsara_drivers set name=%s, active=%s, last_seen_at=now() where account_id=%s and samsara_id=%s",
                             (d.get("name"), active, account_id, sid))
            else:
                match, person_id, reason = choice
                conn.execute("""insert into samsara_drivers (account_id, samsara_id, name, active, person_id, match, match_reason, last_seen_at)
                                values (%s,%s,%s,%s,%s,%s,%s, now())
                                on conflict (account_id, samsara_id) do update set
                                  name=excluded.name, active=excluded.active, person_id=excluded.person_id,
                                  match=excluded.match, match_reason=excluded.match_reason, last_seen_at=now()
                                where samsara_drivers.match not in ('confirmed','ignored') and coalesce(samsara_drivers.match_reason, '') <> all(%s)""",
                             (account_id, sid, d.get("name"), active, person_id, match, reason, list(BY_HAND)))
            n += 1
        end, more = _page(body)
        cursor = end if more else None
        _write_feed(conn, account_id, "drivers", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more:
            return n


def pull_assignments(conn, client, account_id, row):
    """Names are matched on the drivers feed. Assignments only prove the token can see them."""
    now = datetime.now(timezone.utc)
    cursor, n = (row or {}).get("cursor"), 0
    query = {"filterBy": "vehicles", "startTime": (now - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
             "endTime": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "limit": PAGE}
    while True:
        if time.monotonic() > client.deadline:
            return n
        body, cursor = _get_page(client, "/fleet/driver-vehicle-assignments", query, cursor)
        added = len(body.get("data") or [])
        n += added
        end, more = _page(body)
        cursor = end if more else None
        _write_feed(conn, account_id, "assignments", cursor, "ok", None, added, again=more)
        save(conn)
        if not more:
            return n


def _readings(series):
    out = []
    for item in _as_list(series):
        ts = _when(item.get("time") if isinstance(item, dict) else None)
        if ts is None or not isinstance(item, dict):
            continue
        out.append({"ts": ts, "value": item.get("value")})
    return out


def _nearest(series, ts):
    best, best_dt = None, None
    for s in series:
        dt = abs((s["ts"] - ts).total_seconds())
        if dt <= 600 and (best_dt is None or dt < best_dt):
            best, best_dt = s, dt
    return best


def _engine_odometer(conn, account_id) -> set[str]:
    return {r["samsara_id"] for r in conn.execute("select samsara_id from samsara_vehicles where account_id = %s and engine_odometer", (account_id,))}


def _note_engine_odometer(conn, account_id, vehicle, known: set[str]) -> bool:
    """Samsara's own GPS odometer can be far from the dashboard's. A truck never switches back to it, or its miles would jump."""
    sid = str(vehicle.get("id"))
    if sid not in known and vehicle.get("obdOdometerMeters"):
        conn.execute("update samsara_vehicles set engine_odometer = true where account_id = %s and samsara_id = %s", (account_id, sid))
        known.add(sid)
    return sid in known


def _gps_points(vehicle, now, engine_only=False):
    odometers = _readings(vehicle.get("obdOdometerMeters")) or ([] if engine_only else _readings(vehicle.get("gpsOdometerMeters")))
    points = []
    prev = None
    for g in _as_list(vehicle.get("gps")):
        if not isinstance(g, dict):
            continue
        ts = _when(g.get("time"))
        if ts is None or g.get("latitude") is None or g.get("longitude") is None:
            continue
        try:
            speed = None if g.get("speedMilesPerHour") is None else float(g.get("speedMilesPerHour"))
            point = {"ts": ts, "lat": float(g["latitude"]), "lon": float(g["longitude"]),
                     "speed": speed, "heading": None if g.get("headingDegrees") is None else float(g["headingDegrees"])}
        except (TypeError, ValueError):
            continue
        if not possible(point, prev, now):
            continue
        reading = _nearest(odometers, ts)
        point["odometer"] = _odo_ok(metres_to_miles(reading["value"]) if reading else None, None if prev is None else prev.get("odometer"))
        points.append(point)
        prev = point
    points.sort(key=lambda p: p["ts"])
    return points


def _store_points(conn, org, truck_id, device, points):
    if not points:
        return 0, 0
    last = conn.execute("""select id, ts, speed_mph from gps_positions
                            where device_id = %s order by ts desc limit 2""", (device,)).fetchall()
    saved = [{"id": r["id"], "ts": r["ts"], "speed": float(r["speed_mph"] or 0)} for r in reversed(last)]
    kept = thin([*saved, *(p for p in points if not saved or p["ts"] > saved[-1]["ts"])])
    if saved and saved[-1] not in kept:
        conn.execute("delete from gps_positions where id = %s", (saved[-1]["id"],))
    n = odo = 0
    for p in kept:
        if "id" in p:
            continue
        conn.execute("""insert into gps_positions (org_id, truck_id, device_id, ts, lat, lon, speed_mph, heading, odometer, source)
                        values (%s,%s,%s,%s,%s,%s,%s,%s,%s,'samsara') on conflict (org_id, device_id, ts) do nothing""",
                     (org, truck_id, device, p["ts"], round(p["lat"], 6), round(p["lon"], 6),
                      None if p.get("speed") is None else round(p["speed"], 1),
                      None if p.get("heading") is None else round(p["heading"], 1), p.get("odometer")))
        n += 1
        odo += p.get("odometer") is not None
    return n, odo


def pull_gps(conn, client, account_id, row):
    trucks, engine = _confirmed(conn, account_id), _engine_odometer(conn, account_id)
    org, cursor, n, odo = _org(conn), (row or {}).get("cursor"), 0, 0
    now = datetime.now(timezone.utc)
    while True:
        if time.monotonic() > client.deadline:
            return n
        body, cursor = _get_page(client, "/fleet/vehicles/stats/feed",
                                 {"types": "gps,obdOdometerMeters,gpsOdometerMeters"}, cursor)
        added = with_odo = 0
        for v in body.get("data") or []:
            truck = trucks.get(str(v.get("id")))
            if not truck:
                continue
            got, got_odo = _store_points(conn, org, truck, "samsara:" + str(v.get("id")),
                                         _gps_points(v, now, _note_engine_odometer(conn, account_id, v, engine)))
            added += got
            with_odo += got_odo
        n += added
        odo += with_odo
        end, more = _page(body)
        cursor = end or cursor
        _write_feed(conn, account_id, "gps", cursor, "ok", None, added, again=more)
        _write_feed(conn, account_id, "odometer", cursor, "ok", None, with_odo, again=more)
        save(conn)
        if not more or time.monotonic() > client.deadline:
            return n


def _lamps(reading, code_mil) -> list[str]:
    lamps = []
    lights = ((reading.get("j1939") or {}).get("checkEngineLights") or {}) if isinstance(reading, dict) else {}
    for key, name in (("stopIsOn", "stop"), ("warningIsOn", "warning"), ("protectIsOn", "protect"), ("emissionsIsOn", "emissions")):
        if lights.get(key):
            lamps.append(name)
    obd = reading.get("obdii") or {}
    if obd.get("checkEngineLightIsOn") or code_mil:
        lamps.append("check_engine")
    return lamps


def _severity(lamps: list[str]) -> str:
    if "stop" in lamps:
        return "stop"
    if lamps:
        return "warning"
    return "info"


def _fault_codes(reading) -> list[dict]:
    found = []
    j = reading.get("j1939") or {}
    for code in j.get("diagnosticTroubleCodes") or []:
        if code.get("spnId") is None or code.get("fmiId") is None:
            continue
        lamps = _lamps(reading, bool(code.get("milStatus")))
        desc = " — ".join(p for p in (code.get("spnDescription"), code.get("fmiDescription")) if p)
        found.append({"code": f"SPN {code['spnId']} FMI {code['fmiId']}", "description": desc or None,
                      "lamps": lamps, "severity": _severity(lamps), "occurrences": None if code.get("occurrenceCount") is None else int(code["occurrenceCount"])})
    for mod in (reading.get("obdii") or {}).get("diagnosticTroubleCodes") or []:
        for bucket in ("confirmedDtcs", "permanentDtcs"):
            for code in mod.get(bucket) or []:
                short = code.get("dtcShortCode") or (f"P{code['dtcId']}" if code.get("dtcId") is not None else "")
                if not short:
                    continue
                lamps = _lamps(reading, bool(mod.get("milStatus")))
                found.append({"code": short, "description": code.get("dtcDescription"), "lamps": lamps,
                              "severity": _severity(lamps), "occurrences": None})
    return found


def _apply_faults(conn, org, truck_id, when, codes):
    for c in codes:
        conn.execute("""insert into truck_faults (org_id, truck_id, source, code, description, lamps, severity, occurrences, first_seen_at, last_seen_at)
                        values (%s,%s,'samsara',%s,%s,%s,%s,%s,%s,%s)
                        on conflict (truck_id, source, code) where cleared_at is null do update set
                          description = excluded.description, lamps = excluded.lamps, severity = excluded.severity,
                          occurrences = excluded.occurrences, last_seen_at = greatest(truck_faults.last_seen_at, excluded.last_seen_at)""",
                     (org, truck_id, c["code"], c["description"], c["lamps"], c["severity"], c["occurrences"], when, when))
    gone = [c["code"] for c in codes]
    conn.execute("""update truck_faults set cleared_at = %s
                     where truck_id = %s and source = 'samsara' and cleared_at is null and last_seen_at <= %s
                       and not (code = any(%s::text[]))""",
                 (when, truck_id, when, gone))


def pull_faults(conn, client, account_id, row):
    trucks, org = _confirmed(conn, account_id), _org(conn)
    cursor, n = (row or {}).get("cursor"), 0
    while True:
        if time.monotonic() > client.deadline:
            return n
        before = n
        body, cursor = _get_page(client, "/fleet/vehicles/stats/feed", {"types": "faultCodes"}, cursor)
        for v in body.get("data") or []:
            truck = trucks.get(str(v.get("id")))
            if not truck:
                continue
            for reading in _as_list(v.get("faultCodes")):
                when = _when(reading.get("time") if isinstance(reading, dict) else None)
                if when is None:
                    continue
                codes = _fault_codes(reading)
                _apply_faults(conn, org, truck, when, codes)
                n += len(codes)
        end, more = _page(body)
        cursor = end or cursor
        _write_feed(conn, account_id, "faults", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more or time.monotonic() > client.deadline:
            return n


def _driver_name(signature) -> str | None:
    user = (signature or {}).get("signatoryUser") or {}
    return user.get("name")


def pull_dvirs(conn, client, account_id, row):
    trucks, people = _confirmed(conn, account_id), _confirmed_people(conn, account_id)
    org, cursor, n = _org(conn), (row or {}).get("cursor"), 0
    start = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    while True:
        if time.monotonic() > client.deadline:
            return n
        query = {"limit": PAGE} if cursor else {"limit": PAGE, "startTime": start}
        before = n
        body, cursor = _get_page(client, "/dvirs/stream", query, cursor)
        for d in body.get("data") or []:
            kind = KINDS.get(d.get("type") or "", "unspecified")
            result = d.get("safetyStatus")
            done = _when(d.get("endTime") or d.get("startTime"))
            if result not in ("safe", "unsafe", "resolved") or done is None or not d.get("id"):
                continue
            vehicle = str(((d.get("vehicle") or {}).get("id") or ""))
            name = _driver_name(d.get("authorSignature"))
            conn.execute("""insert into truck_inspections (org_id, source, external_id, truck_id, trailer_name, person_id, driver_name, kind, done_at, result, odometer, updated_at)
                            values (%s,'samsara',%s,%s,%s,%s,%s,%s,%s,%s,%s, now())
                            on conflict (org_id, source, external_id) do update set
                              truck_id=excluded.truck_id, trailer_name=excluded.trailer_name, person_id=excluded.person_id,
                              driver_name=excluded.driver_name, kind=excluded.kind, done_at=excluded.done_at,
                              result=excluded.result, odometer=excluded.odometer, updated_at=now()""",
                         (org, str(d["id"]), trucks.get(vehicle), d.get("trailerName"), people.get(_norm_unit(name)), name,
                          kind, done, result, metres_to_miles(d.get("odometerMeters"))))
            n += 1
        end, more = _page(body)
        cursor = end or cursor
        _write_feed(conn, account_id, "dvirs", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more or time.monotonic() > client.deadline:
            return n


def pull_defects(conn, client, account_id, row):
    trucks, org = _confirmed(conn, account_id), _org(conn)
    cursor, n = (row or {}).get("cursor"), 0
    start = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    while True:
        if time.monotonic() > client.deadline:
            return n
        query = {"limit": PAGE} if cursor else {"limit": PAGE, "startTime": start}
        before = n
        body, cursor = _get_page(client, "/defects/stream", query, cursor)
        for d in body.get("data") or []:
            when = _when(d.get("createdAtTime"))
            if not d.get("id") or when is None:
                continue
            vehicle = str(((d.get("vehicle") or {}).get("id") or ""))
            trailer = ((d.get("trailer") or {}).get("name")) if isinstance(d.get("trailer"), dict) else None
            resolved = _when(d.get("resolvedAtTime")) if d.get("isResolved") or d.get("resolvedAtTime") else None
            conn.execute("""insert into inspection_defects (org_id, source, external_id, inspection_external_id, truck_id, trailer_name, kind, comment, reported_at, resolved_at, updated_at)
                            values (%s,'samsara',%s,%s,%s,%s,%s,%s,%s,%s, now())
                            on conflict (org_id, source, external_id) do update set
                              truck_id=excluded.truck_id, trailer_name=excluded.trailer_name, kind=excluded.kind, comment=excluded.comment,
                              resolved_at=excluded.resolved_at, updated_at=now()""",
                         (org, str(d["id"]), str(d["dvirId"]) if d.get("dvirId") else None, trucks.get(vehicle), trailer,
                          d.get("defectType"), d.get("comment"), when, resolved))
            n += 1
        end, more = _page(body)
        cursor = end or cursor
        _write_feed(conn, account_id, "defects", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more or time.monotonic() > client.deadline:
            return n


def _titles(client: Client) -> dict:
    titles, cursor = {}, None
    while True:
        if time.monotonic() > client.deadline:
            return titles
        try:
            body, cursor = _get_page(client, "/maintenance/preventive/schedules", {"limit": PAGE}, cursor)
        except ApiError as e:
            if e.kind == "no_access":
                return titles
            raise
        for s in body.get("data") or []:
            if s.get("id"):
                titles[str(s["id"])] = s.get("title") or "Service"
        end, more = _page(body)
        cursor = end if more else None
        if not more:
            return titles


def _cents(amount):
    if amount in (None, ""):
        return None
    try:
        cents = int(round(float(amount) * 100))
    except (TypeError, ValueError):
        return None
    return cents if cents >= 0 else None


def _day(value):
    ts = _when(value)
    return ts.astimezone(CENTRAL).date() if ts else None


def _one_truck(conn, what, external_id, truck):
    """After a corrected match, the copy on the wrong truck goes away."""
    conn.execute("""delete from external_maintenance where source = 'samsara' and what = %s and external_id = %s
                     and truck_id is distinct from %s and copied_to is null""", (what, external_id, truck))


def pull_schedules(conn, client, account_id, row):
    """Due dates come from /maintenance/preventive/upcoming. The schedule list only has titles and intervals."""
    trucks, titles = _confirmed(conn, account_id), _titles(client)
    org, cursor, n = _org(conn), (row or {}).get("cursor"), 0
    from_start, seen = not cursor, []
    while True:
        if time.monotonic() > client.deadline:
            return n
        before = n
        body, cursor = _get_page(client, "/maintenance/preventive/upcoming", {"limit": PAGE}, cursor)
        for s in body.get("data") or []:
            asset = str(((s.get("asset") or {}).get("id") or ""))
            sched = str(((s.get("schedule") or {}).get("id") or ""))
            truck = trucks.get(asset)
            if not truck or not sched:
                continue
            note = None
            if s.get("dueInDays") is not None:
                note = f"due in {s['dueInDays']} days" if s["dueInDays"] >= 0 else f"{-s['dueInDays']} days overdue"
            seen.append(f"{sched}:{asset}")
            _one_truck(conn, "schedule", seen[-1], truck)
            # copied_to clears when the next service moves forward, so that one can be added to ABN too
            conn.execute("""insert into external_maintenance as em (org_id, source, what, external_id, truck_id, title, status, due_on, due_miles, due_hours, odometer, notes, updated_at)
                            values (%s,'samsara','schedule',%s,%s,%s,%s,%s,%s,%s,%s,%s, now())
                            on conflict (org_id, source, what, external_id, truck_id) do update set
                              title=excluded.title, status=excluded.status, due_on=excluded.due_on, due_miles=excluded.due_miles,
                              due_hours=excluded.due_hours, odometer=excluded.odometer, notes=excluded.notes, updated_at=now(),
                              copied_to=case when coalesce(excluded.due_miles - em.due_miles >= 1000, excluded.due_hours - em.due_hours >= 50,
                                                           excluded.due_on - em.due_on >= 14, false) then null else em.copied_to end""",
                         (org, f"{sched}:{asset}", truck, titles.get(sched) or "Service", s.get("status"), _day(s.get("nextTime")),
                          metres_to_miles(s.get("nextOdometer")), s.get("nextEngineHours"), metres_to_miles(s.get("currentOdometer")), note))
            n += 1
        end, more = _page(body)
        cursor = end if more else None
        if from_start and not more:      # the whole list was read in one go: what is not in it was removed in Samsara
            conn.execute("""delete from external_maintenance where source = 'samsara' and what = 'schedule' and copied_to is null
                             and truck_id = any(%s) and external_id <> all(%s)""", (list(trucks.values()), seen))
        _write_feed(conn, account_id, "schedules", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more:
            return n


def pull_work_orders(conn, client, account_id, row):
    trucks, org = _confirmed(conn, account_id), _org(conn)
    cursor, n = (row or {}).get("cursor"), 0
    start = (datetime.now(timezone.utc) - timedelta(days=90)).strftime("%Y-%m-%dT%H:%M:%SZ")
    while True:
        if time.monotonic() > client.deadline:
            return n
        query = {"limit": PAGE} if cursor else {"limit": PAGE, "startTime": start}
        before = n
        body, cursor = _get_page(client, "/maintenance/work-orders/stream", query, cursor)
        for w in body.get("data") or []:
            truck = trucks.get(str(w.get("assetId") or ""))
            if not truck or not w.get("id"):
                continue
            _one_truck(conn, "work_order", str(w["id"]), truck)
            status = w.get("status")
            closed = _day(w.get("completedAtTime") or w.get("archivedAtTime")) if status in CLOSED else None
            cost = _cents(((w.get("totalCost") or {}).get("amount")))
            shop = ((w.get("maintenanceSite") or {}).get("name"))
            conn.execute("""insert into external_maintenance (org_id, source, what, external_id, truck_id, title, status, due_on, opened_on, closed_on, odometer, cost_cents, shop, notes, updated_at)
                            values (%s,'samsara','work_order',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s, now())
                            on conflict (org_id, source, what, external_id, truck_id) do update set
                              title=excluded.title, status=excluded.status, due_on=excluded.due_on, opened_on=excluded.opened_on,
                              closed_on=excluded.closed_on, odometer=excluded.odometer, cost_cents=excluded.cost_cents,
                              shop=excluded.shop, notes=excluded.notes, updated_at=now()""",
                         (org, str(w["id"]), truck, (w.get("description") or "Work order")[:200], status, _day(w.get("dueAtTime")),
                          _day(w.get("createdAtTime")), closed, metres_to_miles(w.get("odometerMeters")), cost, shop, w.get("closingNotes")))
            n += 1
        end, more = _page(body)
        cursor = end or cursor
        _write_feed(conn, account_id, "work_orders", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more or time.monotonic() > client.deadline:
            return n


def _minutes(ms):
    if ms is None:
        return None
    try:
        return max(0, int(float(ms) // 60000))
    except (TypeError, ValueError):
        return None


def pull_hos(conn, client, account_id, row):
    by_samsara = {r["samsara_id"]: r["person_id"] for r in conn.execute(
        "select samsara_id, person_id from samsara_drivers where account_id = %s and match = 'confirmed' and person_id is not null", (account_id,))}
    org, cursor, n = _org(conn), (row or {}).get("cursor"), 0
    while True:
        if time.monotonic() > client.deadline:
            return n
        before = n
        body, cursor = _get_page(client, "/fleet/hos/clocks", {"limit": PAGE}, cursor)
        for h in body.get("data") or []:
            person = by_samsara.get(str(((h.get("driver") or {}).get("id") or "")))
            if not person:
                continue
            clocks = h.get("clocks") or {}
            duty = ((h.get("currentDutyStatus") or {}).get("hosStatusType"))
            conn.execute("""insert into driver_clocks (org_id, person_id, source, duty_status, drive_left_min, shift_left_min, cycle_left_min, break_in_min, as_of)
                            values (%s,%s,'samsara',%s,%s,%s,%s,%s, now())
                            on conflict (person_id, source) do update set
                              duty_status=excluded.duty_status, drive_left_min=excluded.drive_left_min, shift_left_min=excluded.shift_left_min,
                              cycle_left_min=excluded.cycle_left_min, break_in_min=excluded.break_in_min, as_of=now()""",
                         (org, person, duty, _minutes((clocks.get("drive") or {}).get("driveRemainingDurationMs")),
                          _minutes((clocks.get("shift") or {}).get("shiftRemainingDurationMs")),
                          _minutes((clocks.get("cycle") or {}).get("cycleRemainingDurationMs")),
                          _minutes((clocks.get("break") or {}).get("timeUntilBreakDurationMs"))))
            n += 1
        end, more = _page(body)
        cursor = end if more else None
        _write_feed(conn, account_id, "hos", cursor, "ok", None, n - before, again=more)
        save(conn)
        if not more:
            return n


PULL = {
    "vehicles": pull_vehicles, "drivers": pull_drivers, "assignments": pull_assignments, "gps": pull_gps,
    "faults": pull_faults, "dvirs": pull_dvirs, "defects": pull_defects, "schedules": pull_schedules,
    "work_orders": pull_work_orders, "hos": pull_hos,
}


def _follow_matches(conn, account_id, feed) -> None:
    """When who-is-who changed since this feed was read, read it again from the start: it skipped what had no truck yet."""
    key = conn.execute("""select md5(coalesce(string_agg(pair, ',' order by pair), '')) k from (
                            select 'v' || samsara_id || '=' || truck_id as pair from samsara_vehicles where account_id = %s and match = 'confirmed'
                            union all select 'd' || samsara_id || '=' || person_id from samsara_drivers where account_id = %s and match = 'confirmed') m""",
                       (account_id, account_id)).fetchone()["k"]
    changed = conn.execute("""insert into samsara_feeds (account_id, feed, matched) values (%s, %s, %s)
                              on conflict (account_id, feed) do update set cursor = null, last_run_at = null, matched = excluded.matched
                                where samsara_feeds.matched is distinct from excluded.matched returning id""", (account_id, feed, key)).fetchone()
    if changed and feed == "gps":        # a Samsara vehicle is always the same truck, so a corrected match moves its trail too
        conn.execute("""update gps_positions g set truck_id = v.truck_id from samsara_vehicles v
                         where v.account_id = %s and v.match = 'confirmed' and g.org_id = v.org_id
                           and g.device_id = 'samsara:' || v.samsara_id and g.truck_id is distinct from v.truck_id""", (account_id,))
    gone = "not in (select truck_id from samsara_vehicles where match = 'confirmed')"
    if changed and feed == "faults":
        conn.execute(f"update truck_faults set cleared_at = greatest(now(), last_seen_at) where source = 'samsara' and cleared_at is null and truck_id {gone}")
    if changed and feed in ("schedules", "work_orders"):
        conn.execute(f"delete from external_maintenance where source = 'samsara' and what = %s and copied_to is null and truck_id {gone}",
                     (feed.removesuffix("s"),))
    if changed:
        save(conn)


def _sync_account(conn, account_id, token, base, fresh=False) -> dict:
    global _secret
    _secret = token
    client = Client(base, token, time.monotonic() + BUDGET_S)
    now, out, ok = datetime.now(timezone.utc), {}, False
    if fresh:                            # a new token, or "Check again": try what failed before without waiting a day
        conn.execute("update samsara_feeds set last_run_at = null where account_id = %s and status in ('no_access','error')", (account_id,))
        save(conn)
    for name in ORDER:
        if time.monotonic() > client.deadline:
            break
        if name in FOLLOW:
            _follow_matches(conn, account_id, name)
        row = _feed_row(conn, account_id, name)
        if not _due(row, name, now):
            continue
        try:
            out[name] = PULL[name](conn, client, account_id, row)
            ok = True
        except ApiError as e:
            if e.kind == "refused":
                undo(conn)
                conn.execute("update samsara_accounts set status = 'refused', last_error = %s where id = %s",
                             ("Samsara refused the token", account_id))
                save(conn)
                out["refused"] = True
                return out
            _mark_error(conn, account_id, name, e, (row or {}).get("cursor"))
            out[name] = e.kind
        except Exception as e:           # data we did not expect: show it on the page and go on with the other feeds
            print(f"samsara {name}: {type(e).__name__}: {scrub(e, token)}", file=sys.stderr, flush=True)
            _mark_error(conn, account_id, name, ApiError("data", f"ABN could not read what Samsara sent ({type(e).__name__})"), (row or {}).get("cursor"))
            out[name] = "data"
    if ok:
        conn.execute("update samsara_accounts set status = 'ok', last_ok_at = now(), last_error = null where id = %s and status <> 'refused'", (account_id,))
        save(conn)
    elif out and not out.get("refused"):
        conn.execute("update samsara_accounts set status = 'error', last_error = %s where id = %s and status <> 'refused'",
                     ("Samsara is not answering", account_id))
        save(conn)
    return out


def run(conn) -> dict:
    global _secret
    try:
        accounts = conn.execute("select id, status from samsara_accounts where active and status <> 'refused' order by id").fetchall()
        if not accounts:
            return {"accounts": 0}
        demo = bool(conn.execute("select app.is_demo() d").fetchone()["d"])
        try:
            base = base_url(demo)
        except ApiError as e:
            conn.execute("update samsara_accounts set status = 'error', last_error = %s where active and status <> 'refused'", (str(e),))
            save(conn)
            return {"accounts": len(accounts), "error": str(e)}
        if base is None:
            return {"accounts": len(accounts), "skipped": "demo"}
        out = {"accounts": len(accounts)}
        for acct in accounts:
            token = conn.execute("select app.samsara_token(%s) t", (acct["id"],)).fetchone()["t"]
            if not token:
                continue
            try:
                out[acct["id"]] = _sync_account(conn, acct["id"], token, base, acct["status"] == "new")
            except Exception as e:
                undo(conn)
                raise RuntimeError(scrub(e, _secret)) from None
        return out
    finally:
        _secret = ""


def _history_ok(ts, newest, now, arrived_at, on_load) -> bool:
    # Old points must not become the pin the live map shows, and must not sit in the window the on-time engine reads.
    if ts >= now - timedelta(hours=12):
        return False
    if newest is not None and ts >= newest:
        return False
    if on_load and newest is None:
        return False
    if arrived_at is not None and ts >= arrived_at - timedelta(minutes=30):
        return False
    return True


def history(conn, start: date, end: date, unit: str | None = None) -> dict:
    """Backfill thinned positions for the fuel checks. Safe to stop and run again."""
    demo = bool(conn.execute("select app.is_demo() d").fetchone()["d"])
    base = base_url(demo)
    if base is None:
        return {"skipped": "demo"}
    acct = conn.execute("select id from samsara_accounts where active and status <> 'refused' order by id limit 1").fetchone()
    if not acct:
        return {"accounts": 0}
    token = conn.execute("select app.samsara_token(%s) t", (acct["id"],)).fetchone()["t"]
    if not token:
        return {"error": "No token"}
    trucks = _confirmed(conn, acct["id"])
    if unit:
        row = conn.execute("""select v.samsara_id from samsara_vehicles v join trucks t on t.id = v.truck_id
                               where v.account_id = %s and v.match = 'confirmed' and t.unit_no = %s""", (acct["id"], unit)).fetchone()
        trucks = {row["samsara_id"]: trucks[row["samsara_id"]]} if row and row["samsara_id"] in trucks else {}
    if not trucks:
        return {"inserted": 0, "trucks": 0}
    begin = datetime.combine(start, time_of_day.min, CENTRAL)
    stop = datetime.combine(end + timedelta(days=1), time_of_day.min, CENTRAL)
    global _secret
    _secret = token
    feed = _feed_row(conn, acct["id"], "history")
    saved = (feed["cursor"] if feed else "") or ""
    parts = saved.split("|")
    if len(parts) == 4 and parts[0] == start.isoformat() and parts[1] == end.isoformat() and parts[3] == (unit or ""):
        cursor_at = _when(parts[2])
        if cursor_at is not None and cursor_at >= stop:
            return {"inserted": 0, "trucks": len(trucks), "done": True}
        if cursor_at is not None and begin <= cursor_at < stop:
            begin = cursor_at
    org, inserted, now, engine = _org(conn), 0, datetime.now(timezone.utc), _engine_odometer(conn, acct["id"])
    info = {}
    for sid, truck in trucks.items():
        newest = conn.execute("select max(ts) m from gps_positions where truck_id = %s", (truck,)).fetchone()["m"]
        arrived = conn.execute("""select min(s.arrived_at) m from load_stops s join loads l on l.id = s.load_id
                                   where l.truck_id = %s and s.departed_at is null and s.arrived_at is not null
                                     and l.dispatch_status in ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery')""", (truck,)).fetchone()["m"]
        on_load = conn.execute("""select 1 from loads where truck_id = %s and dispatch_status in
                                   ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery') limit 1""", (truck,)).fetchone()
        info[sid] = (truck, newest, arrived, bool(on_load))
    client = Client(base, token, time.monotonic() + 3600)
    at = begin
    while at < stop:
        nxt = min(at + timedelta(hours=6), stop)
        query = {"types": "gps,obdOdometerMeters,gpsOdometerMeters",
                 "startTime": at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                 "endTime": nxt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
        if unit and len(trucks) == 1:
            query["vehicleIds"] = next(iter(trucks))
        cursor = None
        window_n = 0
        while True:
            body, cursor = _get_page(client, "/fleet/vehicles/stats/history", query, cursor)
            for v in body.get("data") or []:
                got = info.get(str(v.get("id")))
                if not got:
                    continue
                truck, newest, arrived, on_load = got
                points = [p for p in _gps_points(v, now, _note_engine_odometer(conn, acct["id"], v, engine)) if _history_ok(p["ts"], newest, now, arrived, on_load)]
                for p in thin(points):
                    cur = conn.execute("""insert into gps_positions (org_id, truck_id, device_id, ts, lat, lon, speed_mph, heading, odometer, source)
                                    values (%s,%s,%s,%s,%s,%s,%s,%s,%s,'samsara') on conflict (org_id, device_id, ts) do nothing""",
                                 (org, truck, "samsara:" + str(v.get("id")), p["ts"], round(p["lat"], 6), round(p["lon"], 6),
                                  None if p.get("speed") is None else round(p["speed"], 1),
                                  None if p.get("heading") is None else round(p["heading"], 1), p.get("odometer")))
                    window_n += cur.rowcount
            page_end, more = _page(body)
            cursor = page_end if more else None
            if not more:
                break
        inserted += window_n
        mark = f"{start.isoformat()}|{end.isoformat()}|{nxt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}|{unit or ''}"
        _write_feed(conn, acct["id"], "history", mark, "ok", None, window_n)
        save(conn)
        at = nxt
    return {"inserted": inserted, "trucks": len(trucks)}


def history_cmd(start: date, end: date, unit: str | None = None) -> dict:
    global _secret
    from .worker import automation_users, worker_conn
    users = automation_users()
    if not users:
        return {"error": "This company has no owner account"}
    cm, conn = worker_conn(users[0])
    try:
        return history(conn, start, end, unit)
    except Exception as e:
        undo(conn)
        return {"error": scrub(e, _secret)}
    finally:
        _secret = ""
        cm.__exit__(None, None, None)
