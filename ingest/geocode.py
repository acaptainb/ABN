"""Stop locations from street addresses — US Census Bureau geocoder (free, no key).

Off unless ABN_GEOCODER=census. Sends only the stop's street address (business addresses).
Results become *unconfirmed* facilities; a person can move or confirm the pin in ABN.
Stops without a street address are left for a person to place on the map.
"""
from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request

URL = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"


def lookup(address: str) -> tuple[float, float] | None:
    q = urllib.parse.urlencode({"address": address, "benchmark": "Public_AR_Current", "format": "json"})
    req = urllib.request.Request(f"{URL}?{q}", headers={"User-Agent": "ABN fleet software"})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = json.load(r)
    matches = (data.get("result") or {}).get("addressMatches") or []
    if not matches:
        return None
    c = matches[0]["coordinates"]
    return float(c["y"]), float(c["x"])


def run(conn, limit: int = 20) -> dict:
    rows = conn.execute("""select distinct on (lower(coalesce(facility,'')), lower(city), state)
                                  id, facility, address, city, state, zip
                             from load_stops where geocode = 'pending' and departed_at is null
                            order by lower(coalesce(facility,'')), lower(city), state, id limit %s""", (limit,)).fetchall()
    found = missing = 0
    for s in rows:
        if not s["address"]:
            conn.execute("update load_stops set geocode = 'not_found' where id = %s", (s["id"],))
            missing += 1
            continue
        one_line = ", ".join(x for x in (s["address"], s["city"], f"{s['state']} {s['zip'] or ''}".strip()) if x)
        try:
            hit = lookup(one_line)
        except Exception:  # noqa: BLE001 — service down: try again next round
            break
        if hit:
            conn.execute("""insert into facilities (name, address, city, state, zip, lat, lon, located_by)
                            values (%s, %s, %s, %s, %s, %s, %s, 'geocoder')
                            on conflict (org_id, lower(name), lower(city), state) do update
                               set lat = coalesce(facilities.lat, excluded.lat), lon = coalesce(facilities.lon, excluded.lon)""",
                         (s["facility"] or s["address"], s["address"], s["city"], s["state"], s["zip"], hit[0], hit[1]))
            conn.execute("update load_stops set lat = %s, lon = %s, geocode = 'found' where id = %s and lat is null", (hit[0], hit[1], s["id"]))
            found += 1
        else:
            conn.execute("update load_stops set geocode = 'not_found' where id = %s", (s["id"],))
            missing += 1
        conn.commit()
        time.sleep(1)
    conn.commit()
    return {"found": found, "not_found": missing}
