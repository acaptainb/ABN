"""F4 — cash advance, or a non-fuel item worth looking at, on a fuel card (transaction fees and discounts are left out)."""
from ..common import CENTRAL
from .base import Alert, RuleContext

CODE = "F4"


def detect(fills: list[dict], params: dict) -> list[Alert]:
    small = int(params.get("min_other_cents", 2000))
    return [Alert(CODE, str(f["id"]), f"{f['product'].replace('_', ' ')} on fuel card ····{f['card_last4']}",
                  truck_id=f["truck_id"], person_id=f["person_id"], amount_cents=f["amount_cents"],
                  period_start=f["ts"].astimezone(CENTRAL).date(), evidence={"fuel_tx_ids": [f["id"]], "rows": [
                      {"when": f["ts"], "merchant": f["merchant"], "product": f["product"], "amount_cents": f["amount_cents"]}]})
            for f in fills if f["product"] == "cash_advance" and f["amount_cents"] > 0 or f["product"] == "other" and f["amount_cents"] >= small]


def load(ctx: RuleContext):
    return ctx.q("""select id, ts, product, amount_cents, merchant, card_last4, truck_id, person_id from fuel_tx
                     where ts >= (%(start)s::date::timestamp at time zone 'America/Chicago') and ts < ((%(end)s::date + 1)::timestamp at time zone 'America/Chicago')""")
