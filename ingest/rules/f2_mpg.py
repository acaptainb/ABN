"""F2 — truck MPG well below its own trailing baseline (monthly ELD miles ÷ tractor gallons; reefer fuel and DEF left out)."""
from .base import Alert, RuleContext

CODE = "F2"


def detect(rows: list[dict], params: dict) -> list[Alert]:
    """rows: one per truck-month with mpg, ordered oldest→newest per truck; the last is the month checked."""
    drop = float(params.get("mpg_drop_pct", 15)) / 100
    by_truck: dict[int, list[dict]] = {}
    for r in rows:
        by_truck.setdefault(r["truck_id"], []).append(r)
    out = []
    for truck, rs in by_truck.items():
        cur, hist = rs[-1], [r for r in rs[:-1] if r["mpg"]]
        if not cur["mpg"] or len(hist) < 2:
            continue
        base = sum(float(r["mpg"]) for r in hist) / len(hist)
        if float(cur["mpg"]) < base * (1 - drop):
            # escalate when the previous months were also low
            low_run = sum(1 for r in hist[-2:] if float(r["mpg"]) < base * (1 - drop))
            gallons_excess = float(cur["diesel_gallons"]) - float(cur["eld_miles"]) / base
            out.append(Alert(CODE, f"{truck}:{cur['month']}", f"MPG {float(cur['mpg']):.2f} vs. its usual {base:.2f}",
                             truck_id=truck, period_start=cur["month"], amount_cents=int(gallons_excess * float(cur.get("avg_ppg_cents") or 0)) or None,
                             severity="med" if low_run >= 2 else None,
                             evidence={"mpg": cur["mpg"], "baseline_mpg": round(base, 2), "excess_gallons": round(gallons_excess, 1),
                                       "rows": [{"month": r["month"], "mpg": r["mpg"], "gallons": r["diesel_gallons"], "eld_miles": r["eld_miles"]} for r in rs]}))
    return out


def load(ctx: RuleContext):
    return ctx.q("""select p.truck_id, p.month, p.mpg, p.diesel_gallons, p.eld_miles,
                           (select avg(unit_price_cents) from fuel_tx f where f.truck_id = p.truck_id and f.product = 'diesel'
                              and f.ts >= (p.month::timestamp at time zone 'America/Chicago') and f.ts < ((p.month + interval '1 month')::timestamp at time zone 'America/Chicago')) avg_ppg_cents
                      from truck_month_pnl p
                     where p.month between (%(start)s::date - interval '8 months') and %(start)s
                     order by p.truck_id, p.month""")
