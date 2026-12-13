"""F1 — more diesel into the tractor in one fill than its tanks hold (reefer fuel on the same sale doesn't count)."""
from .base import Alert, RuleContext

CODE = "F1"


def detect(fills: list[dict], params: dict) -> list[Alert]:
    tol = float(params.get("tank_tolerance", 1.05))
    out = []
    for f in fills:
        if f["tractor_gal"] and f["tank"] and float(f["tractor_gal"]) > float(f["tank"]) * tol:
            out.append(Alert(CODE, str(f["id"]), f"{float(f['tractor_gal']):.0f} gal fill on a {float(f['tank']):.0f} gal tank",
                             truck_id=f["truck_id"], person_id=f["person_id"], amount_cents=f["amount_cents"],
                             period_start=f["ts"].date(), period_end=f["ts"].date(),
                             evidence={"fuel_tx_ids": [f["id"]], "tank_gal": f["tank"], "rows": [
                                 {"when": f["ts"], "merchant": f["merchant"], "card": f["card_last4"], "gallons": f["tractor_gal"], "total_gallons": f["gallons"], "amount_cents": f["amount_cents"]}]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select f.id, f.ts, f.product, f.gallons, f.tractor_gal, f.amount_cents, f.merchant, f.card_last4, f.truck_id, f.person_id,
                           t.tank_capacity_gal tank from fuel_tx f join trucks t on t.id = f.truck_id
                     where f.ts >= %(start)s and f.ts < %(end)s::date + 1""")
