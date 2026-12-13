"""T1 — tolls that shouldn't be there: unknown transponder, a truck with no load, or the same crossing charged twice."""
from collections import defaultdict
from datetime import timedelta

from .base import Alert, RuleContext

CODE = "T1"


def _row(t: dict) -> dict:
    return {"when": t["ts"], "agency": t["agency"], "plaza": t["plaza"], "state": t["state"], "transponder": t["transponder"], "amount_cents": t["amount_cents"]}


def detect(tolls: list[dict], params: dict) -> list[Alert]:
    """tolls: id, ts, has_time, day, truck_id, unit_no, transponder, plate, agency, plaza, state, amount_cents, has_load."""
    minimum = int(params.get("min_amount_cents", 500))
    window = timedelta(minutes=int(params.get("duplicate_minutes", 10)))
    out: list[Alert] = []
    charges = sorted((t for t in tolls if t["amount_cents"] > 0), key=lambda t: (t["ts"], t["id"]))

    # One alert per transponder (or truck and day), not one per plaza
    unknown, idle = defaultdict(list), defaultdict(list)
    for t in charges:
        if t["truck_id"] is None:
            unknown[t["transponder"] or t["plate"] or "no number"].append(t)
        elif not t["has_load"]:
            idle[(t["truck_id"], t["day"])].append(t)
    for who, ts in unknown.items():
        total = sum(t["amount_cents"] for t in ts)
        out.append(Alert(CODE, f"unknown:{who}:{ts[0]['day']:%Y-%m}", f"{len(ts)} toll(s) on transponder {who}, which isn't on any truck",
                         amount_cents=total, period_start=ts[0]["day"], period_end=ts[-1]["day"],
                         evidence={"toll_tx_ids": [t["id"] for t in ts], "rows": [_row(t) for t in ts[:50]]}))
    for (truck, day), ts in idle.items():
        total = sum(t["amount_cents"] for t in ts)
        if total >= minimum:
            out.append(Alert(CODE, f"noload:{truck}:{day}", f"Truck {ts[0]['unit_no']}: {total / 100:,.2f} in tolls with no load around {day:%b %d}",
                             truck_id=truck, amount_cents=total, period_start=day, period_end=day,
                             evidence={"toll_tx_ids": [t["id"] for t in ts], "rows": [_row(t) for t in ts[:50]]}))

    last: dict[tuple, dict] = {}
    for t in charges:
        if not t["has_time"] or not (t["transponder"] or t["truck_id"]):
            continue        # with only a date, two crossings in one day can't be told from a double charge
        key = (t["transponder"] or t["truck_id"], t["agency"], t["plaza"], t["amount_cents"])
        prev = last.get(key)
        if prev and t["ts"] - prev["ts"] <= window:
            out.append(Alert(CODE, f"twice:{prev['id']}:{t['id']}", f"Toll charged twice: {t['amount_cents'] / 100:,.2f} at {t['plaza'] or t['agency'] or 'the same plaza'}",
                             truck_id=t["truck_id"], amount_cents=t["amount_cents"], period_start=t["day"], period_end=t["day"],
                             evidence={"toll_tx_ids": [prev["id"], t["id"]], "rows": [_row(prev), _row(t)]}))
        last[key] = t
    return out


def load(ctx: RuleContext, params: dict):
    from ..importers.tolls import link_trucks
    link_trucks(ctx.conn)
    return ctx.q("""
        select x.*, t.unit_no,
               exists (select 1 from valid_loads l where l.truck_id = x.truck_id
                        and x.day between l.pu_date - %(margin)s::int and coalesce(l.del_date, l.pu_date) + %(margin)s::int) has_load
          from (select tt.id, tt.ts, tt.has_time, (tt.ts at time zone 'America/Chicago')::date as day, tt.truck_id, tt.transponder, tt.plate,
                       tt.agency, tt.plaza, tt.state, tt.amount_cents
                  from toll_tx tt left join import_batches b on b.id = tt.batch_id where b.voided_at is null) x
          left join trucks t on t.id = x.truck_id
         where x.day between %(start)s and %(end)s""", {"margin": int(params.get("load_margin_days", 1))})
