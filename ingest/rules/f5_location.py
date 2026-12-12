"""F5 — fill far from where the truck's GPS says it was. Needs the GPS feed; silent until then."""
from math import asin, cos, radians, sin, sqrt

from .base import Alert, RuleContext

CODE = "F5"


def miles_between(a_lat, a_lon, b_lat, b_lon) -> float:
    a_lat, a_lon, b_lat, b_lon = map(lambda v: radians(float(v)), (a_lat, a_lon, b_lat, b_lon))
    h = sin((b_lat - a_lat) / 2) ** 2 + cos(a_lat) * cos(b_lat) * sin((b_lon - a_lon) / 2) ** 2
    return 2 * 3958.8 * asin(sqrt(h))


def detect(pairs: list[dict], params: dict) -> list[Alert]:
    limit = float(params.get("max_distance_mi", 25))
    out = []
    for p in pairs:
        d = miles_between(p["lat"], p["lon"], p["g_lat"], p["g_lon"])
        if d > limit:
            out.append(Alert(CODE, str(p["id"]), f"Fill {d:.0f} mi from the truck's GPS position",
                             truck_id=p["truck_id"], person_id=p["person_id"], amount_cents=p["amount_cents"], period_start=p["ts"].date(),
                             evidence={"fuel_tx_ids": [p["id"]], "distance_mi": round(d, 1), "rows": [
                                 {"fill_at": p["ts"], "merchant": p["merchant"], "fill_lat": p["lat"], "fill_lon": p["lon"],
                                  "gps_at": p["g_ts"], "gps_lat": p["g_lat"], "gps_lon": p["g_lon"], "amount_cents": p["amount_cents"]}]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select f.id, f.ts, f.lat, f.lon, f.amount_cents, f.merchant, f.truck_id, f.person_id, g.ts g_ts, g.lat g_lat, g.lon g_lon
                      from fuel_tx f
                      join lateral (select * from gps_positions g where g.truck_id = f.truck_id
                                     and g.ts between f.ts - interval '30 minutes' and f.ts + interval '30 minutes'
                                     order by abs(extract(epoch from g.ts - f.ts)) limit 1) g on true
                     where f.lat is not null and f.ts >= %(start)s and f.ts < %(end)s::date + 1""")
