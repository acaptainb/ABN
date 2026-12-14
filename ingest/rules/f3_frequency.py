"""F3 — too many diesel stops in a short window (24 h count, or two stops within N hours). Several sales at one stop count once."""
from datetime import timedelta

from ..common import CENTRAL
from .base import Alert, RuleContext
from .visits import date_only, visits

CODE = "F3"


def detect(fills: list[dict], params: dict) -> list[Alert]:
    max24 = int(params.get("max_fills_24h", 2))
    hours = float(params.get("min_hours_between", 2))
    day, gap = timedelta(hours=24), timedelta(hours=hours)
    out, flagged = [], set()
    for truck, stops in visits(fills).items():
        for i, stop in enumerate(stops):
            f = stop[0]
            if date_only(f):                                  # only the date is known: count that date, never the hours
                window, close = [s for s in stops[i:] if s[0]["ts"] == f["ts"]], False
            else:
                later = [s for s in stops[i:] if not date_only(s[0])]
                window = [s for s in later if s[0]["ts"] - f["ts"] <= day]
                close = len(later) > 1 and later[1][0]["ts"] - f["ts"] < gap
            if (len(window) > max24 or close) and f["id"] not in flagged:
                group = window if len(window) > max24 else window[:2]
                sales = [x for s in group for x in s]
                flagged.update(x["id"] for x in sales)
                out.append(Alert(CODE, f"{truck}:{f['id']}", f"{len(group)} diesel fills in {'24 h' if len(window) > max24 else f'under {hours:g} h'}",
                                 truck_id=truck, amount_cents=sum(x["amount_cents"] for x in sales), period_start=f["ts"].astimezone(CENTRAL).date(), period_end=sales[-1]["ts"].astimezone(CENTRAL).date(),
                                 evidence={"fuel_tx_ids": [x["id"] for x in sales], "rows": [
                                     {"when": x["ts"], "merchant": x["merchant"], "card": x["card_last4"], "gallons": x["gallons"], "amount_cents": x["amount_cents"]} for x in sales]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select id, ts, product, gallons, amount_cents, merchant, city, card_last4, truck_id from fuel_tx
                     where truck_id is not null and ts >= ((%(start)s::date - 1)::timestamp at time zone 'America/Chicago') and ts < ((%(end)s::date + 1)::timestamp at time zone 'America/Chicago')""")
