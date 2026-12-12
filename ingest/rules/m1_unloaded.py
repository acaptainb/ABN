"""M1 — ELD miles with no load. Until GPS gives 48 h windows, compares monthly ELD vs loaded miles."""
from .base import Alert, RuleContext

CODE = "M1"


def detect(rows: list[dict], params: dict) -> list[Alert]:
    # 150 unloaded miles per 48 h ≈ 2,250 per month; deadhead between loads is normal, so flag the excess
    monthly = float(params.get("monthly_unloaded_miles", float(params.get("unloaded_miles", 150)) * 15))
    out = []
    for r in rows:
        if r["eld_miles"] and (float(r["eld_miles"]) - float(r["loaded_miles"] or 0)) > monthly:
            un = float(r["eld_miles"]) - float(r["loaded_miles"] or 0)
            out.append(Alert(CODE, f"{r['truck_id']}:{r['month']}", f"{un:,.0f} ELD miles with no load this month",
                             truck_id=r["truck_id"], period_start=r["month"],
                             evidence={"eld_miles": r["eld_miles"], "loaded_miles": r["loaded_miles"], "unloaded_miles": round(un)}))
    return out


def load(ctx: RuleContext):
    return ctx.q("select truck_id, month, eld_miles, loaded_miles from truck_month_pnl where month = %(start)s")
