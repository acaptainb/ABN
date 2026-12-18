"""A small Samsara on this machine, for tests and demos.

  python -m ingest samsara-fake

Reads unit numbers and VINs from the database in DATABASE_URL when it can.
Switches (GET http://127.0.0.1:<port>/__switch?...): token=bad, feed=/fleet/hos/clocks&code=403,
code=429&retry=1, code=500, slow=15, cursor=expired, echo=1, clear=1.
"""
from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PAGE = 4

FLEET = [
    {"id": f"sv{i:02d}", "name": f"{100 + i}", "vin": f"1FUJGLDR1CLBP1{i:03d}", "licensePlate": f"PLT{100 + i}",
     "make": "Freightliner", "model": "Cascadia", "year": "2019"}
    for i in range(1, 13)
]
DRIVERS = [
    {"id": "sd01", "name": "T24 Anna", "phone": "555-0100-0199", "licenseNumber": "D1234567", "username": "anna.login", "driverActivationStatus": "active"},
    {"id": "sd02", "name": "T24 Bob", "phone": "555-0100-0288", "licenseNumber": "D7654321", "username": "bob.login", "driverActivationStatus": "active"},
    {"id": "sd03", "name": "Nobody Special", "phone": "555-0100-0377", "licenseNumber": "D0001111", "username": "nobody.login", "driverActivationStatus": "active"},
]


class State:
    def __init__(self, trucks=None, driver_name=None):
        self.fleet = [dict(v) for v in FLEET]
        if trucks:
            for v, t in zip(self.fleet, trucks):
                if t.get("unit"):
                    v["name"] = str(t["unit"])
                if t.get("vin"):
                    v["vin"] = str(t["vin"])
                if t.get("plate"):
                    v["licensePlate"] = str(t["plate"])
        self.drivers = [dict(d) for d in DRIVERS]
        if driver_name:
            self.drivers[0]["name"] = driver_name
        self.lock = threading.Lock()
        self.hits: list[tuple[str, str]] = []
        self.refuse = False
        self.no_access: set[str] = set()
        self.rate_left = 0
        self.retry_after = "1"
        self.error_left = 0
        self.slow = 0.0
        self.expire = False
        self.echo = False
        self.gps_round = 0
        self.fault_round = 0

    def record(self, method, path):
        with self.lock:
            self.hits.append((method, path))


def _now():
    return datetime.now(timezone.utc).replace(microsecond=0)


def _iso(ts):
    return ts.strftime("%Y-%m-%dT%H:%M:%SZ")


def _burst(vehicle, end):
    """Seven fixes, five seconds apart, moving then stopped, ending at `end`."""
    gps, obd = [], []
    base = 800_000 * 1609.344 + int(vehicle["id"][-2:]) * 1000
    for i in range(7):
        ts = end - timedelta(seconds=5 * (6 - i))
        gps.append({"time": _iso(ts), "latitude": 41.88 + int(vehicle["id"][-2:]) * 0.01,
                    "longitude": -87.63 - i * 0.001, "speedMilesPerHour": 60 if i < 4 else 0,
                    "headingDegrees": 90 if i < 4 else 0})
        obd.append({"time": _iso(ts), "value": int(base + i * 160.9344)})
    return gps, obd


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def do_POST(self):
        self._json(405, {"message": "ABN only reads Samsara"})

    do_PUT = do_PATCH = do_DELETE = do_POST

    def do_GET(self):
        parsed = urlparse(self.path)
        path, qs = parsed.path, parse_qs(parsed.query)
        state: State = self.server.state
        if path == "/__switch":
            self._switch(state, qs)
            return
        state.record("GET", path)
        if state.slow:
            time.sleep(state.slow)
        if state.refuse:
            self._json(401, {"message": "invalid token"})
            return
        after = (qs.get("after") or [None])[0]
        if state.expire and after:
            self._json(400, {"message": "The cursor has expired", "requestId": "fake"})
            return
        if any(path.startswith(p) for p in state.no_access):
            self._json(403, {"message": "Permission denied"})
            return
        if state.rate_left > 0:
            with state.lock:
                state.rate_left -= 1
            self._json(429, {"message": "Too many requests"}, {"Retry-After": state.retry_after})
            return
        if state.error_left > 0:
            with state.lock:
                state.error_left -= 1
            token = (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
            message = f"down {token}" if state.echo else "down"
            self._json(500, {"message": message})
            return
        try:
            self._route(state, path, qs)
        except Exception:
            self._json(500, {"message": "fake failed"})

    def _switch(self, state: State, qs):
        if "clear" in qs:
            state.refuse = state.expire = state.echo = False
            state.no_access, state.rate_left, state.error_left, state.slow = set(), 0, 0, 0.0
        if qs.get("token") == ["bad"]:
            state.refuse = True
        if "feed" in qs:
            state.no_access.add(qs["feed"][0])
        if qs.get("code") == ["429"]:
            state.rate_left = int((qs.get("times") or ["1"])[0])
            state.retry_after = (qs.get("retry") or ["1"])[0]
        if qs.get("code") == ["500"]:
            state.error_left = int((qs.get("times") or ["5"])[0])
        if "slow" in qs:
            state.slow = float(qs["slow"][0])
        if qs.get("cursor") == ["expired"]:
            state.expire = True
        if "echo" in qs:
            state.echo = True
        self._json(200, {"ok": True})

    def _route(self, state: State, path, qs):
        if path == "/fleet/vehicles":
            self._page(state.fleet, qs, lambda v: v)
        elif path == "/fleet/drivers":
            self._page(state.drivers, qs, lambda d: d)
        elif path == "/fleet/driver-vehicle-assignments":
            now = _now()
            rows = [{"driver": {"id": "sd01", "name": state.drivers[0]["name"]}, "vehicle": {"id": state.fleet[0]["id"]},
                     "startTime": _iso(now - timedelta(hours=2)), "endTime": _iso(now), "assignmentType": "HOS"}]
            self._page(rows, qs, lambda r: r)
        elif path == "/fleet/vehicles/stats/feed":
            types = (qs.get("types") or [""])[0]
            self._stats(state, types, (qs.get("after") or [None])[0], history=False)
        elif path == "/fleet/vehicles/stats/history":
            self._history(state, qs)
        elif path == "/dvirs/stream":
            v = state.fleet[0]
            now = _now()
            row = {"id": "dvir1", "safetyStatus": "unsafe", "type": "preTrip", "startTime": _iso(now - timedelta(hours=5)),
                   "endTime": _iso(now - timedelta(hours=5) + timedelta(minutes=10)), "odometerMeters": 800_000 * 1609,
                   "vehicle": {"id": v["id"], "name": v["name"]}, "trailerName": "T-9",
                   "authorSignature": {"signatoryUser": {"id": "sd01", "name": state.drivers[0]["name"]}, "signedAtTime": _iso(now), "type": "driver"}}
            self._page([row], qs, lambda r: r)
        elif path == "/defects/stream":
            v = state.fleet[0]
            now = _now()
            row = {"id": "def1", "dvirId": "dvir1", "defectType": "Brakes", "comment": "worn", "isResolved": False,
                   "createdAtTime": _iso(now - timedelta(hours=5)), "vehicle": {"id": v["id"], "name": v["name"]}}
            self._page([row], qs, lambda r: r)
        elif path == "/maintenance/preventive/schedules":
            rows = [{"id": "sch1", "title": "Oil and filters", "distanceInterval": 24140160},
                    {"id": "sch2", "title": "DOT inspection", "dateIntervalMs": 90 * 86400000}]
            self._page(rows, qs, lambda r: r)
        elif path == "/maintenance/preventive/upcoming":
            a, b = state.fleet[0], state.fleet[1]
            now = _now()
            rows = [
                {"asset": {"id": a["id"]}, "schedule": {"id": "sch1"}, "status": "overdue", "dueInDays": -2,
                 "nextTime": _iso(now - timedelta(days=2)), "nextOdometer": 810000 * 1609, "nextEngineHours": 12000, "currentOdometer": 800000 * 1609},
                {"asset": {"id": b["id"]}, "schedule": {"id": "sch2"}, "status": "upcoming", "dueInDays": 3,
                 "nextTime": _iso(now + timedelta(days=3)), "nextOdometer": 820000 * 1609, "nextEngineHours": 12500, "currentOdometer": 800000 * 1609},
            ]
            self._page(rows, qs, lambda r: r)
        elif path == "/maintenance/work-orders/stream":
            v = state.fleet[0]
            now = _now()
            row = {"id": "wo1", "assetId": v["id"], "description": "Replace brake shoes", "status": "Open",
                   "createdAtTime": _iso(now - timedelta(days=1)), "dueAtTime": _iso(now + timedelta(days=2)),
                   "odometerMeters": int(800000 * 1609.344), "totalCost": {"amount": "150.25", "currency": "usd"},
                   "maintenanceSite": {"name": "Yard shop"}, "closingNotes": None}
            self._page([row], qs, lambda r: r)
        elif path == "/fleet/hos/clocks":
            d = state.drivers[0]
            row = {"driver": {"id": d["id"], "name": d["name"]}, "currentDutyStatus": {"hosStatusType": "driving"},
                   "clocks": {"drive": {"driveRemainingDurationMs": 3_600_000}, "shift": {"shiftRemainingDurationMs": 7_200_000},
                              "cycle": {"cycleRemainingDurationMs": 18_000_000}, "break": {"timeUntilBreakDurationMs": 1_800_000}}}
            self._page([row], qs, lambda r: r)
        else:
            self._json(404, {"message": "unknown"})

    def _page(self, rows, qs, shape):
        try:
            offset = int((qs.get("after") or ["0"])[0] or 0)
        except ValueError:
            offset = 0
        chunk = rows[offset:offset + PAGE]
        nxt = offset + PAGE
        more = nxt < len(rows)
        self._json(200, {"data": [shape(r) for r in chunk], "pagination": {"endCursor": str(nxt) if more else "", "hasNextPage": more}})

    def _stats(self, state: State, types, after, history):
        end = _now()
        data = []
        if "faultCodes" in types:
            state.fault_round += 1
            reading_time = _iso(end)
            for i, v in enumerate(state.fleet):
                if i == 0 and state.fault_round == 1:
                    codes = [{"spnId": 3226, "fmiId": 5, "spnDescription": "NOx sensor", "fmiDescription": "Voltage below normal",
                              "occurrenceCount": 4, "milStatus": 1, "txId": 0}]
                    lights = {"stopIsOn": True, "warningIsOn": False, "protectIsOn": False, "emissionsIsOn": True}
                elif i == 1:
                    fault = {"time": reading_time, "obdii": {"checkEngineLightIsOn": True, "diagnosticTroubleCodes": [
                        {"confirmedDtcs": [{"dtcShortCode": "P0100", "dtcDescription": "Mass air flow", "dtcId": 100}], "milStatus": True, "pendingDtcs": [], "permanentDtcs": []}]}}
                    data.append({"id": v["id"], "name": v["name"], "faultCodes": [fault]})
                    continue
                else:
                    codes, lights = [], {"stopIsOn": False, "warningIsOn": False, "protectIsOn": False, "emissionsIsOn": False}
                fault = {"time": reading_time, "j1939": {"checkEngineLights": lights, "diagnosticTroubleCodes": codes}}
                data.append({"id": v["id"], "name": v["name"], "faultCodes": [fault]})
        else:
            state.gps_round += 1
            when = end if not after else end
            for v in state.fleet:
                gps, obd = _burst(v, when)
                if after:
                    gps, obd = gps[-1:], obd[-1:]
                data.append({"id": v["id"], "name": v["name"], "gps": gps, "obdOdometerMeters": obd, "gpsOdometerMeters": []})
        self._json(200, {"data": data, "pagination": {"endCursor": "feed-1" if not after else "feed-2", "hasNextPage": False}})

    def _history(self, state: State, qs):
        start = datetime.fromisoformat((qs.get("startTime") or [_iso(_now())])[0].replace("Z", "+00:00"))
        want = set((qs.get("vehicleIds") or [""])[0].split(",")) - {""}
        data = []
        for v in state.fleet:
            if want and v["id"] not in want:
                continue
            gps, obd = _burst(v, start + timedelta(minutes=5))
            data.append({"id": v["id"], "name": v["name"], "gps": gps, "obdOdometerMeters": obd})
        self._json(200, {"data": data, "pagination": {"endCursor": "", "hasNextPage": False}})

    def _json(self, code, obj, headers=None):
        raw = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)


def load_trucks():
    url = os.environ.get("DATABASE_URL")
    if not url:
        return None
    try:
        import psycopg
        from psycopg.rows import dict_row
        with psycopg.connect(url, row_factory=dict_row, connect_timeout=5) as c:
            rows = c.execute("select unit_no, vin, plate from trucks where active order by unit_no limit 12").fetchall()
        return [{"unit": r["unit_no"], "vin": r["vin"], "plate": r["plate"]} for r in rows]
    except Exception:
        return None


def serve(trucks=None, driver_name=None, port=0) -> ThreadingHTTPServer:
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    httpd.daemon_threads = True
    httpd.state = State(trucks, driver_name)
    thread = threading.Thread(target=httpd.serve_forever, name="samsara-fake", daemon=True)
    thread.start()
    return httpd


def main() -> int:
    port = int(os.environ.get("ABN_SAMSARA_FAKE_PORT", "8791"))
    trucks = load_trucks()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    httpd.daemon_threads = True
    httpd.state = State(trucks)
    n = sum(1 for t in (trucks or []) if t.get("vin") or t.get("unit"))
    print(f"fake Samsara on http://127.0.0.1:{httpd.server_address[1]} ({n} trucks named from the database)", flush=True)
    httpd.serve_forever()
    return 0
