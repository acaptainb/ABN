"""F4 — cash advance or a non-fuel item on a fuel card."""
from .base import Alert, RuleContext

CODE = "F4"


def detect(fills: list[dict], params: dict) -> list[Alert]:
    return [Alert(CODE, str(f["id"]), f"{f['product'].replace('_', ' ')} on fuel card ····{f['card_last4']}",
                  truck_id=f["truck_id"], person_id=f["person_id"], amount_cents=f["amount_cents"],
                  period_start=f["ts"].date(), evidence={"fuel_tx_ids": [f["id"]], "rows": [
                      {"when": f["ts"], "merchant": f["merchant"], "product": f["product"], "amount_cents": f["amount_cents"]}]})
            for f in fills if f["product"] in ("cash_advance", "other")]


def load(ctx: RuleContext):
    return ctx.q("""select id, ts, product, amount_cents, merchant, card_last4, truck_id, person_id from fuel_tx
                     where ts >= %(start)s and ts < %(end)s::date + 1""")
