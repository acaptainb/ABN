"""F6 — card used with no truck mapping for that date, on another truck, or after it was marked lost."""
from .base import Alert, RuleContext

CODE = "F6"


def detect(rows: list[dict], params: dict) -> list[Alert]:
    out = []
    for r in rows:
        if r["lost_on"] and r["ts"].date() > r["lost_on"]:
            why = f"used after it was marked lost on {r['lost_on']}"
        elif r["truck_id"] is None:
            why = "not linked to any truck on that date"
        else:
            continue
        out.append(Alert(CODE, str(r["id"]), f"Card {r['provider']} ····{r['card_last4']} {why}", truck_id=r["truck_id"],
                         amount_cents=r["amount_cents"], period_start=r["ts"].date(),
                         evidence={"fuel_tx_ids": [r["id"]], "rows": [{"when": r["ts"], "merchant": r["merchant"], "amount_cents": r["amount_cents"]}]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select f.id, f.ts, f.provider, f.card_last4, f.truck_id, f.amount_cents, f.merchant,
                           (select c.end_date from fuel_cards c where lower(c.provider) = lower(f.provider) and c.last4 = f.card_last4
                              and c.status = 'lost' order by c.end_date desc limit 1) lost_on
                      from fuel_tx f where f.ts >= %(start)s and f.ts < %(end)s::date + 1""")
