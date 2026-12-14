"""F5 — the truck was never near the fill. Needs the GPS feed; silent until then.

Card networks stamp the sale when the pump is authorized, when it finishes, or when the batch is sent, so the truck counts
as present if it was near the station at any moment from 2 h before to 30 min after the printed time.
"""
from math import asin, cos, radians, sin, sqrt

from ..common import CENTRAL
from ..timezones import SPLIT
from .base import Alert, RuleContext

CODE = "F5"


def miles_between(a_lat, a_lon, b_lat, b_lon) -> float:
    a_lat, a_lon, b_lat, b_lon = map(lambda v: radians(float(v)), (a_lat, a_lon, b_lat, b_lon))
    h = sin((b_lat - a_lat) / 2) ** 2 + cos(a_lat) * cos(b_lat) * sin((b_lon - a_lon) / 2) ** 2
    return 2 * 3958.8 * asin(sqrt(h))


def detect(pairs: list[dict], params: dict) -> list[Alert]:
    """pairs: one per fill, with the GPS point in the window that is nearest to the station."""
    limit = float(params.get("max_distance_mi", 25))
    out = []
    for p in pairs:
        d = miles_between(p["lat"], p["lon"], p["g_lat"], p["g_lon"])
        if d > limit:
            out.append(Alert(CODE, str(p["id"]), f"Fill {d:.0f} mi from the truck's GPS position",
                             truck_id=p["truck_id"], person_id=p["person_id"], amount_cents=p["amount_cents"], period_start=p["ts"].astimezone(CENTRAL).date(),
                             evidence={"fuel_tx_ids": [p["id"]], "distance_mi": round(d, 1), "rows": [
                                 {"fill_at": p["ts"], "merchant": p["merchant"], "fill_lat": p["lat"], "fill_lon": p["lon"],
                                  "gps_at": p["g_ts"], "gps_lat": p["g_lat"], "gps_lon": p["g_lon"], "amount_cents": p["amount_cents"]}]}))
    return out


def load(ctx: RuleContext, params: dict):
    # States with two time zones get an extra hour each way. Fills that only came with a date (stored as midnight) can't be checked.
    return ctx.q("""select f.id, f.ts, f.lat, f.lon, f.amount_cents, f.merchant, f.truck_id, f.person_id, g.ts g_ts, g.lat g_lat, g.lon g_lon
                      from fuel_tx f
                      left join import_batches b on b.id = f.batch_id
                      cross join lateral (select case when upper(f.state) = any(%(split)s) then 60 else 0 end extra) z
                      join lateral (select g.ts, g.lat, g.lon from gps_positions g where g.truck_id = f.truck_id
                                     and g.ts between f.ts - make_interval(mins => %(before)s + z.extra) and f.ts + make_interval(mins => %(after)s + z.extra)
                                     order by app.miles(g.lat, g.lon, f.lat, f.lon), g.ts limit 1) g on true
                     where f.lat is not null and b.voided_at is null
                       and f.ts >= (%(start)s::date::timestamp at time zone 'America/Chicago') and f.ts < ((%(end)s::date + 1)::timestamp at time zone 'America/Chicago')
                       and (f.ts at time zone 'America/Chicago')::time <> '00:00'""",
                 {"split": sorted(SPLIT), "before": int(params.get("window_before_min", 120)), "after": int(params.get("window_after_min", 30))})
