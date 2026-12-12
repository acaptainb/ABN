"""F3 — too many diesel fills in a short window (24 h count, or two fills within N hours)."""
from datetime import timedelta

from .base import Alert, RuleContext

CODE = "F3"


def detect(fills: list[dict], params: dict) -> list[Alert]:
    max24 = int(params.get("max_fills_24h", 2))
    gap = timedelta(hours=float(params.get("min_hours_between", 2)))
    by_truck: dict[int, list[dict]] = {}
    for f in sorted(fills, key=lambda x: x["ts"]):
        if f["product"] == "diesel":
            by_truck.setdefault(f["truck_id"], []).append(f)
    out, flagged = [], set()
    for truck, fs in by_truck.items():
        for i, f in enumerate(fs):
            window = [g for g in fs[i:] if g["ts"] - f["ts"] <= timedelta(hours=24)]
            close = i + 1 < len(fs) and fs[i + 1]["ts"] - f["ts"] < gap
            if (len(window) > max24 or close) and f["id"] not in flagged:
                group = window if len(window) > max24 else fs[i:i + 2]
                flagged.update(g["id"] for g in group)
                out.append(Alert(CODE, f"{truck}:{f['id']}",
                                 f"{len(group)} diesel fills in {'24 h' if len(window) > max24 else 'under ' + str(gap.seconds // 3600) + ' h'}",
                                 truck_id=truck, amount_cents=sum(g["amount_cents"] for g in group),
                                 period_start=f["ts"].date(), period_end=group[-1]["ts"].date(),
                                 evidence={"fuel_tx_ids": [g["id"] for g in group], "rows": [
                                     {"when": g["ts"], "merchant": g["merchant"], "card": g["card_last4"], "gallons": g["gallons"], "amount_cents": g["amount_cents"]} for g in group]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select id, ts, product, gallons, amount_cents, merchant, card_last4, truck_id from fuel_tx
                     where truck_id is not null and ts >= %(start)s::date - 1 and ts < %(end)s::date + 1""")
