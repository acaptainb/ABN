"""F1 — more diesel into the tractor at one stop than its tanks hold, also when it was split into several sales
(reefer fuel on the same sale doesn't count)."""
from ..common import CENTRAL
from .base import Alert, RuleContext
from .visits import visits

CODE = "F1"


def detect(fills: list[dict], params: dict) -> list[Alert]:
    tol = float(params.get("tank_tolerance", 1.05))
    out = []
    for stops in visits(fills).values():
        for stop in stops:
            f, gallons = stop[0], sum(float(x["tractor_gal"] or 0) for x in stop)
            if f["tank"] and gallons > float(f["tank"]) * tol:
                out.append(Alert(CODE, str(f["id"]), f"{gallons:.0f} gal fill on a {float(f['tank']):.0f} gal tank" + (f" ({len(stop)} sales at one stop)" if len(stop) > 1 else ""),
                                 truck_id=f["truck_id"], person_id=f["person_id"], amount_cents=sum(x["amount_cents"] for x in stop),
                                 period_start=f["ts"].astimezone(CENTRAL).date(), period_end=f["ts"].astimezone(CENTRAL).date(),
                                 evidence={"fuel_tx_ids": [x["id"] for x in stop], "tank_gal": f["tank"], "rows": [
                                     {"when": x["ts"], "merchant": x["merchant"], "card": x["card_last4"], "gallons": x["tractor_gal"], "total_gallons": x["gallons"], "amount_cents": x["amount_cents"]} for x in stop]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select f.id, f.ts, f.product, f.gallons, f.tractor_gal, f.amount_cents, f.merchant, f.city, f.card_last4, f.truck_id, f.person_id,
                           t.tank_capacity_gal tank from fuel_tx f join trucks t on t.id = f.truck_id
                     where f.ts >= (%(start)s::date::timestamp at time zone 'America/Chicago') and f.ts < ((%(end)s::date + 1)::timestamp at time zone 'America/Chicago')""")
