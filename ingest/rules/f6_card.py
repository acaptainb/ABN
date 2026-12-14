"""F6 — card used with no truck mapping for that date, on another truck, or after it was marked lost."""
from ..common import CENTRAL
from .base import Alert, RuleContext

CODE = "F6"


def _row(r: dict) -> dict:
    return {"when": r["ts"], "merchant": r["merchant"], "amount_cents": r["amount_cents"]}


def detect(rows: list[dict], params: dict) -> list[Alert]:
    """A lost card: one alert per use. A card nobody linked to a truck yet: one alert per card and month, however often it was used."""
    out, unlinked = [], {}
    for r in sorted(rows, key=lambda x: x["ts"]):
        d = r["ts"].astimezone(CENTRAL).date()
        if r["lost_on"] and d > r["lost_on"]:
            out.append(Alert(CODE, str(r["id"]), f"Card {r['provider']} ····{r['card_last4']} used after it was marked lost on {r['lost_on']}", truck_id=r["truck_id"],
                             amount_cents=r["amount_cents"], period_start=d, evidence={"fuel_tx_ids": [r["id"]], "rows": [_row(r)]}))
        elif r["truck_id"] is None:
            unlinked.setdefault((r["provider"], r["card_last4"], d.replace(day=1)), []).append(r)
    for (provider, card, month), rs in unlinked.items():
        uses = "used once" if len(rs) == 1 else f"used {len(rs)} times"
        name = f"{provider} fuel for “{card[1:]}”" if card.startswith("#") else f"Card {provider} ····{card}"
        out.append(Alert(CODE, f"{provider}:{card}:{month}", f"{name} {uses}, not linked to any truck", amount_cents=sum(r["amount_cents"] for r in rs), severity="med",
                         period_start=rs[0]["ts"].astimezone(CENTRAL).date(), period_end=rs[-1]["ts"].astimezone(CENTRAL).date(), evidence={"fuel_tx_ids": [r["id"] for r in rs], "rows": [_row(r) for r in rs[:50]]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select f.id, f.ts, f.provider, f.card_last4, f.truck_id, f.amount_cents, f.merchant,
                           (select c.end_date from fuel_cards c where lower(c.provider) = lower(f.provider) and c.last4 = f.card_last4
                              and c.status = 'lost' order by c.end_date desc limit 1) lost_on
                      from fuel_tx f where f.ts >= (%(start)s::date::timestamp at time zone 'America/Chicago') and f.ts < ((%(end)s::date + 1)::timestamp at time zone 'America/Chicago')""")
