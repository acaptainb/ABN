"""Phase 5 — business intelligence findings. Plain statistics and rules (no AI), with evidence.

Each detector is a pure function (unit-tested) fed by one SQL query. The worker runs `run(conn)`
every 30 minutes per company. A finding that is no longer true is marked resolved automatically;
one a person dismissed stays dismissed.

  mpg_drift          weekly MPG far below the truck's own trend (EWMA baseline, z-score)
  card_cluster       different trucks' cards used at the same station within minutes
  off_hours_fuel     fuel bought at night / weekends while the truck had no load
  expense_spike      a cost category well above its usual month
  truck_cost_high    cost per mile well above the fleet's middle truck
  losing_loads       loads and lanes that lost money
  profit_change      a truck's month profit moved a lot from the month before
  idle_truck         a truck that sat without loads most of the last 30 days
  repeat_repair      the same repair on the same truck within 90 days
  broker_slow_pay    a broker paying clearly later than it used to, or paying loads short
  lane_rate_floor    a lane whose rate per mile (empty miles included) is below break-even (driver pay included)
  over_budget        a cost type over its monthly budget, or heading there
  dot_file           driver or truck files a DOT audit would find incomplete (one finding for the company)
  duplicate_customer one broker probably saved twice under two spellings
  repair_cost_rising repairs on a truck costing far more than the 90 days before
"""
from __future__ import annotations

import json
import statistics as st
from datetime import date, datetime, timedelta
from decimal import Decimal

from . import names
from .rules.visits import date_only

Finding = dict  # kind, category, severity, title, body, evidence, amount_cents, is_estimate, link, truck_id, person_id, key


def f(v) -> float:
    return float(v) if isinstance(v, (int, float, Decimal)) else 0.0


def money(c) -> str:
    return f"${f(c) / 100:,.0f}"


# ───────────── detectors (pure) ─────────────
def broker_drift(invoices: list[dict], shorts: list[dict], later_by: int = 7, min_each: int = 3) -> list[Finding]:
    """invoices: customer_id, name, terms, days_to_pay, recent (paid in the last 60 days?) — paid ones only.
    shorts: customer_id, name, loads, short_cents (last 90 days)."""
    out = []
    by: dict[int, list[dict]] = {}
    for x in invoices:
        by.setdefault(x["customer_id"], []).append(x)
    for cid, xs in by.items():
        new, old = ([f(x["days_to_pay"]) for x in xs if bool(x["recent"]) is want] for want in (True, False))
        if len(new) < min_each or len(old) < min_each:
            continue
        now, before, terms = st.median(new), st.median(old), f(xs[0]["terms"])      # the middle one: a single stuck invoice isn't a trend
        if now >= before + later_by and now > terms:
            out.append({
                "kind": "broker_slow_pay", "category": "profit", "severity": "high" if now >= terms + 30 else "warn",
                "title": f"{xs[0]['name']} now pays in {now:.0f} days (was {before:.0f}, terms {terms:.0f})",
                "body": f"Middle of {len(new)} invoices paid in the last 60 days, against {len(old)} before that. Call them before booking more loads.",
                "amount_cents": None, "is_estimate": False, "evidence": {"customer_id": cid, "days_now": now, "days_before": before, "terms": terms},
                "link": "/reports?r=brokers", "key": f"slowpay:{cid}"})
    for x in shorts:
        if x["loads"] >= 2:
            out.append({
                "kind": "broker_slow_pay", "category": "profit", "severity": "warn",
                "title": f"{x['name']} paid {x['loads']} loads short in 90 days ({money(x['short_cents'])})",
                "body": "The final pay was below the rate confirmation. Check the reason on each load and dispute what isn't right.",
                "amount_cents": int(f(x["short_cents"])), "is_estimate": False, "evidence": {"customer_id": x["customer_id"], "loads": x["loads"]},
                "link": "/reports?r=brokers", "key": f"shortpay:{x['customer_id']}"})
    return out


def break_even(costs_cents, driver_pay_cents, gross_cents, loaded_miles, total_miles, min_miles: int = 5000) -> dict | None:
    """Rate per mile at which a load stops losing money. Driver pay follows the rate (most drivers get a percentage), so it is
    taken as a share of the gross: rate − share × rate = costs. costs: truck costs + overhead, without driver pay."""
    share = f(driver_pay_cents) / f(gross_cents) if f(gross_cents) > 0 else 0.0
    if f(loaded_miles) < min_miles or f(costs_cents) <= 0 or share >= 0.95:
        return None
    need = f(costs_cents) / (1 - share)
    return {"loaded": need / f(loaded_miles), "total": need / max(f(total_miles), f(loaded_miles)), "miles": f(loaded_miles)}


def lane_floor(lanes: list[dict], floor: float | None, min_loads: int = 3) -> list[Finding]:
    """lanes: lane, loads, revenue_cents, miles (loaded + empty before) on company trucks. floor: break-even cents per total mile."""
    if not floor:
        return []
    out = []
    for x in lanes:
        if x["loads"] < min_loads or "?" in x["lane"] or f(x["miles"]) <= 0:
            continue
        rate = f(x["revenue_cents"]) / f(x["miles"])
        if rate < floor * 0.98:                       # within 2%: too close to call
            out.append({
                "kind": "lane_rate_floor", "category": "profit", "severity": "warn",
                "title": f"Lane {x['lane']} pays ${rate / 100:.2f}/mile; break-even is ${floor / 100:.2f}",
                "body": f"{x['loads']} loads in the last 90 days. Empty miles, truck costs, overhead and driver pay are included. Ask at least ${floor / 100:.2f} per total mile on this lane.",
                "amount_cents": int((floor - rate) * f(x["miles"])), "is_estimate": True,
                "evidence": {"rate_per_mile_cents": round(rate, 1), "break_even_cents": round(floor, 1), "loads": x["loads"], "miles": f(x["miles"])},
                "link": "/reports?r=lanes", "key": f"lanefloor:{x['lane']}"})
    return out


def over_budget(rows: list[dict], slack: float = 1.05) -> list[Finding]:
    """rows: month, entity_id, company, bucket, budget_cents, actual_cents, expected_cents — this month and the last, costs only."""
    out = []
    for r in rows:
        plan, now, end = f(r["budget_cents"]), f(r["actual_cents"]), f(r["expected_cents"])
        if plan <= 0 or max(now, end) <= plan * slack:
            continue
        name, over = r["bucket"].replace("_", " "), now > plan * slack
        out.append({
            "kind": "over_budget", "category": "cost", "severity": "warn" if over else "info",
            "title": f"{r['company']}: {name} {'is over' if over else 'is heading over'} budget for {r['month']:%B}",
            "body": f"{money(now)} of {money(plan)} planned ({now / plan:.0%})." + ("" if over else f" At this pace the month ends near {money(end)}."),
            "amount_cents": int((now if over else end) - plan), "is_estimate": not over, "evidence": {k: int(f(r[k])) for k in ("budget_cents", "actual_cents", "expected_cents")},
            "link": f"/reports?r=budget&m={r['month']:%Y-%m}", "key": f"budget:{r['entity_id']}:{r['bucket']}:{r['month']}"})
    return out


def dot_files(rows: list[dict]) -> list[Finding]:
    """rows: subject, label, missing, expired — every driver and truck. One finding: a list to work through, not one per paper."""
    bad = sorted((r for r in rows if r["missing"] or r["expired"]), key=lambda r: (-r["expired"], -r["missing"], r["label"]))
    if not bad:
        return []
    gone = sum(r["expired"] for r in bad)

    def gaps(r: dict) -> str:
        what = ", ".join(f"{r[k]} {k}" for k in ("expired", "missing") if r[k])
        return f"{'Truck ' if r['subject'] == 'truck' else ''}{r['label']} ({what})"
    return [{"kind": "dot_file", "category": "fleet", "severity": "warn" if gone else "info",
             "title": f"{len(bad)} of {len(rows)} driver and truck files are incomplete",
             "body": "First: " + "; ".join(map(gaps, bad[:5])) + ".",
             "amount_cents": None, "is_estimate": False, "evidence": {"files": len(bad), "expired": gone, "missing": sum(r["missing"] for r in bad)},
             "link": "/compliance", "key": "dotfile"}]


def duplicate_customers(customers: list[dict]) -> list[Finding]:
    return [{"kind": "duplicate_customer", "category": "profit", "severity": "info",
             "title": f"{a['name']} and {b['name']} may be the same company",
             "body": "Unpaid invoices, payment speed and lane profit are split between them. Merge them if it's one company; dismiss this if it isn't.",
             "amount_cents": None, "is_estimate": False, "evidence": {"keep_id": a["id"], "duplicate_id": b["id"]},
             "link": f"/admin/customers/{b['id']}", "key": f"dupcust:{a['id']}:{b['id']}"} for a, b in names.duplicates(customers)[:20]]


def ewma(xs: list[float], alpha: float = 0.3) -> float:
    m = xs[0]
    for x in xs[1:]:
        m = alpha * x + (1 - alpha) * m
    return m


def mpg_drift(weeks: list[dict], min_weeks: int = 6, z_cut: float = -2.0, drop_cut: float = 0.08) -> list[Finding]:
    """weeks: truck_id, unit_no, week, miles, gallons, ppg_cents — oldest→newest per truck."""
    by: dict[int, list[dict]] = {}
    for w in weeks:
        if f(w["gallons"]) >= 40 and f(w["miles"]) > 0:
            by.setdefault(w["truck_id"], []).append(w)
    out = []
    for truck, ws in by.items():
        if len(ws) < min_weeks + 1:
            continue
        mpgs = [f(w["miles"]) / f(w["gallons"]) for w in ws]
        hist, cur = mpgs[:-1], mpgs[-1]
        sd = st.pstdev(hist)
        base = ewma(hist)
        if sd < 0.05:
            sd = 0.05
        z = (cur - st.mean(hist)) / sd
        drop = 1 - cur / base
        if z <= z_cut and drop >= drop_cut:
            last = ws[-1]
            extra_gal = f(last["gallons"]) - f(last["miles"]) / base
            out.append({
                "kind": "mpg_drift", "category": "fuel", "severity": "high" if z <= -3 else "warn", "truck_id": truck,
                "title": f"Truck {last['unit_no']}: MPG dropped to {cur:.2f} (usually {base:.2f})",
                "body": f"Week of {last['week']}: {drop:.0%} below its trend (z = {z:.1f}). About {extra_gal:.0f} extra gallons — check fuel card use, idling, or a mechanical problem.",
                "amount_cents": int(max(extra_gal, 0) * f(last.get("ppg_cents"))) or None, "is_estimate": True,
                "evidence": {"weeks": [{"week": str(w["week"]), "miles": f(w["miles"]), "gallons": f(w["gallons"]), "mpg": round(m, 2)} for w, m in zip(ws, mpgs)],
                             "baseline_ewma": round(base, 2), "z": round(z, 2)},
                "link": f"/trucks/{truck}", "key": f"mpg:{truck}:{last['week']}"})
    return out


def card_clusters(fills: list[dict], window_min: int = 20) -> list[Finding]:
    """fills: id, ts, merchant, city, state, truck_id, unit_no, card_last4, gallons, amount_cents, far_miles (truck's GPS distance at that time, or None)."""
    fills = sorted((x for x in fills if not date_only(x)), key=lambda x: x["ts"])      # without a time, "within minutes" means nothing
    out, seen = [], set()      # seen: fills already reported, so A+B+C isn't reported again as B+C
    for i, a in enumerate(fills):
        if a["id"] in seen:
            continue
        group = [a]
        for b in fills[i + 1:]:
            if (b["ts"] - a["ts"]).total_seconds() > window_min * 60:
                break
            if (b["merchant"], b["city"]) == (a["merchant"], a["city"]) and b["truck_id"] != a["truck_id"]:
                group.append(b)
        trucks = {g["truck_id"] for g in group}
        if len(trucks) < 2:
            continue
        key = f"cluster:{min(g['id'] for g in group)}"
        seen.update(g["id"] for g in group)
        away = [g for g in group if g.get("far_miles") is not None and f(g["far_miles"]) > 30]
        out.append({
            "kind": "card_cluster", "category": "fuel", "severity": "high" if away else "warn",
            "title": f"{len(trucks)} trucks' cards used at {a['merchant']} ({a['city']}, {a['state']}) within {window_min} min",
            "body": ("Truck " + ", ".join(sorted({str(g['unit_no']) for g in away})) + " was far away by GPS at that time — a card may be used for another vehicle."
                     if away else "Can be normal (trucks traveling together); otherwise a card may be fueling a vehicle it doesn't belong to."),
            "amount_cents": sum(int(f(g["amount_cents"])) for g in group), "is_estimate": False,
            "evidence": {"fills": [{"id": g["id"], "ts": g["ts"].isoformat(), "truck": g["unit_no"], "card": g["card_last4"], "gallons": f(g["gallons"]),
                                    "amount_cents": int(f(g["amount_cents"])), "truck_gps_miles_away": g.get("far_miles")} for g in group]},
            "truck_id": (away[0] if away else a)["truck_id"], "link": "/fuel", "key": key})
    return out


def off_hours_fuel(fills: list[dict]) -> list[Finding]:
    """fills: id, local_ts (company time), truck_id, unit_no, merchant, city, state, amount_cents, gallons, on_load (bool)."""
    out = []
    for x in fills:
        t: datetime = x["local_ts"]
        night = t.hour < 4 and (t.hour, t.minute, t.second) != (0, 0, 0)       # midnight sharp: the file had no time
        weekend = t.weekday() >= 5
        if (night or weekend) and not x["on_load"]:
            out.append({
                "kind": "off_hours_fuel", "category": "fuel", "severity": "warn", "truck_id": x["truck_id"],
                "title": f"Truck {x['unit_no']}: fuel {'at night' if night else 'on the weekend'} with no load",
                "body": f"{t:%a %b %d %I:%M %p} at {x['merchant']} ({x['city']}, {x['state']}): {f(x['gallons']):.0f} gal, {money(x['amount_cents'])}. The truck had no load that day.",
                "amount_cents": int(f(x["amount_cents"])), "is_estimate": False, "evidence": {"fuel_tx_id": x["id"]},
                "link": "/fuel", "key": f"offhours:{x['id']}"})
    return out


def expense_spikes(rows: list[dict], z_cut: float = 2.0, min_cents: int = 50_000) -> list[Finding]:
    """rows: category_id, category, month, cents (positive spend) — oldest→newest per category; the last month is checked."""
    by: dict[int, list[dict]] = {}
    for r in rows:
        by.setdefault(r["category_id"], []).append(r)
    out = []
    for cat, rs in by.items():
        if len(rs) < 4:
            continue
        hist, cur = [f(r["cents"]) for r in rs[:-1]], f(rs[-1]["cents"])
        mean, sd = st.mean(hist), max(st.pstdev(hist), 1.0)
        z = (cur - mean) / sd
        if z >= z_cut and cur - mean >= min_cents and cur >= mean * 1.3:
            out.append({
                "kind": "expense_spike", "category": "cost", "severity": "warn",
                "title": f"{rs[-1]['category']}: {money(cur)} in {rs[-1]['month']:%B} (usually about {money(mean)})",
                "body": f"{money(cur - mean)} above its usual month (z = {z:.1f}). Open Expenses to see which payments.",
                "amount_cents": int(cur - mean), "is_estimate": False,
                "evidence": {"months": [{"month": str(r["month"]), "cents": int(f(r["cents"]))} for r in rs]},
                "link": "/expenses", "key": f"spike:{cat}:{rs[-1]['month']}"})
    return out


def truck_cost_high(rows: list[dict], ratio: float = 1.3) -> list[Finding]:
    """rows: truck_id, unit_no, miles, cost_cents (last 90 days)."""
    cpm = {r["truck_id"]: f(r["cost_cents"]) / f(r["miles"]) for r in rows if f(r["miles"]) >= 2000}
    if len(cpm) < 3:
        return []
    med = st.median(cpm.values())
    out = []
    for r in rows:
        v = cpm.get(r["truck_id"])
        if v and v >= med * ratio:
            out.append({
                "kind": "truck_cost_high", "category": "cost", "severity": "warn", "truck_id": r["truck_id"],
                "title": f"Truck {r['unit_no']} costs ${v / 100:.2f}/mile (fleet middle ${med / 100:.2f})",
                "body": f"Last 90 days, without driver pay: {money(r['cost_cents'])} over {f(r['miles']):,.0f} miles. Look at fuel, repairs and fixed costs on the truck page.",
                "amount_cents": int((v - med) * f(r["miles"])), "is_estimate": True,
                "evidence": {"cost_per_mile_cents": round(v, 1), "fleet_median_cents": round(med, 1), "miles": f(r["miles"])},
                "link": f"/trucks/{r['truck_id']}", "key": f"cpm:{r['truck_id']}:{date.today():%Y-%m}"})
    return out


def losing(loads: list[dict]) -> list[Finding]:
    """loads: load_id, load_number, lane, unit_no, truck_id, profit_cents, revenue_status — last 30 days."""
    out = []
    bad = [x for x in loads if f(x["profit_cents"]) < 0]
    if bad:
        total = sum(f(x["profit_cents"]) for x in bad)
        worst = sorted(bad, key=lambda x: f(x["profit_cents"]))[:5]
        out.append({
            "kind": "losing_loads", "category": "profit", "severity": "warn" if len(bad) >= 3 else "info",
            "title": f"{len(bad)} loads lost money in the last 30 days ({money(-total)} total)",
            "body": "Worst: " + "; ".join(f"{x['load_number']} {x['lane']} {money(x['profit_cents'])}" for x in worst)
                    + ". Estimated until paid (fuel is shared by miles).",
            "amount_cents": int(-total), "is_estimate": any(x["revenue_status"] != "final" for x in bad),
            "evidence": {"loads": [{"load_id": x["load_id"], "load": x["load_number"], "profit_cents": int(f(x["profit_cents"]))} for x in worst]},
            "link": "/reports?r=loads", "key": f"losing:{date.today():%Y-%m}"})
    lanes: dict[str, list[dict]] = {}
    for x in loads:
        lanes.setdefault(x["lane"], []).append(x)
    for lane, xs in lanes.items():
        if len(xs) >= 3 and "?" not in lane and st.mean(f(x["profit_cents"]) for x in xs) < 0:
            out.append({
                "kind": "losing_loads", "category": "profit", "severity": "warn",
                "title": f"Lane {lane} loses money on average ({len(xs)} loads)",
                "body": f"Average {money(st.mean(f(x['profit_cents']) for x in xs))} per load in the last 30 days. Ask for a better rate or avoid this lane.",
                "amount_cents": int(-sum(f(x["profit_cents"]) for x in xs)), "is_estimate": True,
                "evidence": {"loads": [x["load_number"] for x in xs]}, "link": "/reports?r=lanes", "key": f"lane:{lane}:{date.today():%Y-%m}"})
    return out


def profit_change(rows: list[dict], pct: float = 0.3, min_cents: int = 200_000) -> list[Finding]:
    """rows: truck_id, unit_no, prev_cents, cur_cents, month (last full month)."""
    out = []
    for r in rows:
        prev, cur = f(r["prev_cents"]), f(r["cur_cents"])
        diff = cur - prev
        if abs(diff) >= min_cents and (prev == 0 or abs(diff) / abs(prev) >= pct):
            up = diff > 0
            out.append({
                "kind": "profit_change", "category": "profit", "severity": "info" if up else "warn", "truck_id": r["truck_id"],
                "title": f"Truck {r['unit_no']}: profit {'up' if up else 'down'} {money(abs(diff))} in {r['month']:%B}",
                "body": f"{money(prev)} → {money(cur)} (after its share of company overhead).",
                "amount_cents": int(abs(diff)), "is_estimate": False, "evidence": {"prev_cents": int(prev), "cur_cents": int(cur)},
                "link": f"/trucks/{r['truck_id']}", "key": f"pchange:{r['truck_id']}:{r['month']}"})
    return out


def idle_trucks(rows: list[dict], min_util: float = 60.0) -> list[Finding]:
    """rows: truck_id, unit_no, utilization_pct, busy_days, status (last 30 days)."""
    return [{
        "kind": "idle_truck", "category": "fleet", "severity": "warn", "truck_id": r["truck_id"],
        "title": f"Truck {r['unit_no']} worked {r['busy_days']} of the last 30 days",
        "body": f"Utilization {f(r['utilization_pct']):.0f}%. Every idle day still costs the truck payment and insurance.",
        "amount_cents": None, "is_estimate": False, "evidence": {"utilization_pct": f(r["utilization_pct"])},
        "link": f"/trucks/{r['truck_id']}", "key": f"idle:{r['truck_id']}:{date.today():%Y-%m}"}
        for r in rows if f(r["utilization_pct"]) < min_util and r["status"] not in ("maintenance", "out_of_service", "inactive")]


def repairs(rows: list[dict]) -> list[Finding]:
    """rows: service records last 180 days: id, truck_id, unit_no, kind, title, opened_on, cost_cents."""
    out = []
    routine = {"oil", "pm_a", "pm_b", "dot_inspection"}
    by: dict[tuple, list[dict]] = {}
    for r in rows:
        if r["kind"] not in routine:
            by.setdefault((r["truck_id"], r["kind"]), []).append(r)
    for (truck, kind), rs in by.items():
        rs.sort(key=lambda r: r["opened_on"])
        recent = [r for r in rs if r["opened_on"] >= date.today() - timedelta(days=90)]
        if len(recent) >= 2:
            out.append({
                "kind": "repeat_repair", "category": "maintenance", "severity": "warn", "truck_id": truck,
                "title": f"Truck {rs[0]['unit_no']}: {len(recent)} {kind.replace('_', ' ')} jobs in 90 days",
                "body": "; ".join(f"{r['opened_on']:%b %d} {r['title']} {money(r['cost_cents'])}" for r in recent) + ". The first fix may not have solved it.",
                "amount_cents": sum(int(f(r["cost_cents"])) for r in recent), "is_estimate": False,
                "evidence": {"service_record_ids": [r["id"] for r in recent]}, "link": f"/maintenance?truck={truck}",
                "key": f"repeat:{truck}:{kind}:{recent[-1]['id']}"})
    trucks: dict[int, list[dict]] = {}
    for r in rows:
        trucks.setdefault(r["truck_id"], []).append(r)
    for truck, rs in trucks.items():
        cur = sum(f(r["cost_cents"]) for r in rs if r["opened_on"] >= date.today() - timedelta(days=90))
        prev = sum(f(r["cost_cents"]) for r in rs if r["opened_on"] < date.today() - timedelta(days=90))
        if cur >= 150_000 and cur >= max(prev, 1) * 1.5:
            out.append({
                "kind": "repair_cost_rising", "category": "maintenance", "severity": "warn", "truck_id": truck,
                "title": f"Truck {rs[0]['unit_no']}: repairs {money(cur)} in 90 days (before: {money(prev)})",
                "body": "Repair spending is climbing. Compare with the truck's age and payment — it may be time to plan a replacement.",
                "amount_cents": int(cur - prev), "is_estimate": False, "evidence": {"last_90_cents": int(cur), "prior_90_cents": int(prev)},
                "link": f"/maintenance?truck={truck}", "key": f"repaircost:{truck}:{date.today():%Y-%m}"})
    return out


# ───────────── data + storage ─────────────
def _week_rows(conn) -> list[dict]:
    """Weekly miles (load miles spread over each load's days, +12% empty miles) and diesel gallons per truck, last 16 weeks."""
    return conn.execute("""
        with wk as (select generate_series(date_trunc('week', current_date - 7 * 16), date_trunc('week', current_date - 7), interval '1 week')::date week),
        miles as (
          select l.truck_id, date_trunc('week', d)::date week, sum(l.loaded_miles * 1.12 / (coalesce(l.del_date, l.pu_date) - l.pu_date + 1)) miles
            from valid_loads l cross join lateral generate_series(l.pu_date, coalesce(l.del_date, l.pu_date), interval '1 day') d
           where l.truck_id is not null and l.dispatch_status <> 'cancelled' and l.pu_date > current_date - 7 * 18 group by 1, 2),
        gal as (
          select truck_id, date_trunc('week', (ts at time zone 'America/Chicago'))::date week, sum(tractor_gal) gallons, avg(unit_price_cents) ppg
            from fuel_tx left join import_batches b on b.id = batch_id
           where product = 'diesel' and truck_id is not null and b.voided_at is null and ts > now() - interval '18 weeks' group by 1, 2)
        select t.id truck_id, t.unit_no, wk.week, coalesce(m.miles, 0) miles, coalesce(g.gallons, 0) gallons, g.ppg ppg_cents
          from trucks t cross join wk left join miles m on m.truck_id = t.id and m.week = wk.week left join gal g on g.truck_id = t.id and g.week = wk.week
         where t.active order by t.id, wk.week""").fetchall()


def cost_floor(conn) -> dict | None:
    """Break-even per mile from the last three full months of company trucks."""
    m = conn.execute("""
        select sum(company_costs_cents + coalesce(overhead_share_cents, 0)) costs, sum(driver_pay_cents) pay, sum(gross_cents) gross,
               to_char(min(month), 'Mon') || '–' || to_char(max(month), 'Mon YYYY') months
          from truck_month_pnl_alloc where ownership = 'company'
           and month >= date_trunc('month', current_date) - interval '3 months' and month < date_trunc('month', current_date)""").fetchone()
    d = conn.execute("""
        select sum(c.loaded_miles) loaded, sum(c.loaded_miles + coalesce(c.deadhead_miles, 0)) total
          from load_chain c join trucks t on t.id = c.truck_id and t.ownership = 'company'
         where c.pu_date >= date_trunc('month', current_date) - interval '3 months' and c.pu_date < date_trunc('month', current_date)""").fetchone()
    b = break_even(m["costs"], m["pay"], m["gross"], d["loaded"], d["total"])
    return {**b, "months": m["months"]} if b else None


def collect(conn) -> list[Finding]:
    q = lambda sql, *a: conn.execute(sql, a).fetchall()  # noqa: E731
    found: list[Finding] = []
    found += mpg_drift(_week_rows(conn))
    found += card_clusters(q("""
        select f.id, f.ts, coalesce(f.merchant, '?') merchant, coalesce(f.city, '?') city, coalesce(f.state, '') state, f.truck_id, t.unit_no, f.card_last4,
               f.gallons, f.amount_cents,
               (select round(app.miles(g.lat, g.lon, f.lat, f.lon), 0) from gps_positions g
                 where g.truck_id = f.truck_id and f.lat is not null and g.ts between f.ts - interval '2 hours' and f.ts + interval '30 minutes'
                 order by app.miles(g.lat, g.lon, f.lat, f.lon) limit 1) far_miles
          from fuel_tx f join trucks t on t.id = f.truck_id where f.ts > now() - interval '45 days' order by f.ts"""))
    found += off_hours_fuel(q("""
        select f.id, (f.ts at time zone 'America/Chicago') local_ts, f.truck_id, t.unit_no, f.merchant, f.city, f.state, f.amount_cents, f.gallons,
               exists (select 1 from loads l where l.truck_id = f.truck_id and l.dispatch_status <> 'cancelled'
                        and (f.ts at time zone 'America/Chicago')::date between l.pu_date - 1 and coalesce(l.del_date, l.pu_date) + 1) on_load
          from fuel_tx f join trucks t on t.id = f.truck_id where f.ts > now() - interval '45 days'
           -- "no load" means something only when this truck's loads are being entered
           and exists (select 1 from valid_loads l where l.truck_id = f.truck_id and l.pu_date < f.ts::date)
           and exists (select 1 from valid_loads l where l.truck_id = f.truck_id and l.pu_date > f.ts::date)"""))
    found += expense_spikes(q("""
        select c.id category_id, c.name category, date_trunc('month', b.posted_date)::date as month, sum(-b.amount_cents) as cents
          from bank_tx_lines b join categories c on c.id = b.category_id left join import_batches ib on ib.id = b.batch_id
         where ib.voided_at is null and not b.is_personal and c.kind = 'cost' and b.amount_cents < 0 and b.posted_date >= date_trunc('month', current_date) - interval '7 months'
           and b.posted_date < date_trunc('month', current_date)
         group by 1, 2, 3 order by 1, 3"""))
    found += over_budget(q("""select * from budget_vs_actual where bucket <> 'revenue' and month >= date_trunc('month', current_date) - interval '1 month'"""))
    found += dot_files(q("select * from dot_file_summary"))
    found += duplicate_customers(q("select id, name, mc from customers where active and merged_into is null"))
    found += truck_cost_high(q("""
        select p.truck_id, p.unit_no, sum(p.miles) miles, sum(p.company_costs_cents + coalesce(p.overhead_share_cents, 0)) cost_cents
          from truck_month_pnl_alloc p where p.month >= date_trunc('month', current_date) - interval '3 months' and p.month < date_trunc('month', current_date)
         group by 1, 2"""))
    found += losing(q("""
        select lp.load_id, coalesce(lp.load_number, lp.load_id::text) load_number, coalesce(lp.origin_state, '?') || '→' || coalesce(lp.dest_state, '?') lane, t.unit_no, lp.truck_id,
               (lp.revenue_cents - lp.pay_cents - lp.expense_cents - lp.fuel_share_cents) profit_cents, lp.revenue_status
          from load_profit lp left join trucks t on t.id = lp.truck_id
         where lp.pu_date > current_date - 30 and lp.pu_date <= current_date"""))
    found += profit_change(q("""
        select c.truck_id, c.unit_no, c.month as month, coalesce(p.truck_net_cents - coalesce(p.overhead_share_cents, 0), 0) prev_cents,
               c.truck_net_cents - coalesce(c.overhead_share_cents, 0) cur_cents
          from truck_month_pnl_alloc c left join truck_month_pnl_alloc p on p.truck_id = c.truck_id and p.month = c.month - interval '1 month'
         where c.month = date_trunc('month', current_date) - interval '1 month' and c.load_count > 0 and p.load_count > 0       -- not a month that wasn't entered
           -- a first import that starts mid-month makes that month look smaller than the next: wait until both months were fully on the books
           and (select min(l.pu_date) from valid_loads l where l.truck_id = c.truck_id) <= (c.month - interval '1 month')::date
           -- an owner-operator's costs come back when the settlement is approved: until both months are, the two can't be compared
           and (c.ownership <> 'owner_op' or (c.recovered_cents > 0 and p.recovered_cents > 0))"""))
    found += idle_trucks(q("""
        select tp.truck_id, tp.unit_no, tp.utilization_pct, tp.busy_days, t.status
          from app.truck_performance(30) tp join trucks t on t.id = tp.truck_id
         where (t.in_service_date is null or t.in_service_date < current_date - 30)
           and exists (select 1 from valid_loads l where l.entity_id = t.entity_id and l.pu_date < current_date - 30)       -- loads haven't been entered that long
        """))
    found += repairs(q("""
        select r.id, r.truck_id, t.unit_no, r.kind, r.title, r.opened_on, r.cost_cents
          from service_records r join trucks t on t.id = r.truck_id where r.opened_on > current_date - 180"""))
    found += broker_drift(q("""
        select b.customer_id, c.name, c.payment_terms_days terms, paid.on_date - b.issue_date days_to_pay, paid.on_date > current_date - 60 recent
          from invoice_balances b join customers c on c.id = b.customer_id
          join lateral (select max(p.received_on) on_date from payment_allocations a join customer_payments p on p.id = a.payment_id where a.invoice_id = b.invoice_id) paid on true
         where b.display_status = 'paid' and paid.on_date > current_date - 240"""), q("""
        select c.id customer_id, c.name, count(*)::int loads, sum(l.rate_con_cents - l.revenue_cents)::bigint short_cents
          from valid_loads l join customers c on c.id = l.customer_id
         where l.pu_date > current_date - 90 and l.rate_con_cents > l.revenue_cents group by 1, 2"""))
    floor = cost_floor(conn)
    found += lane_floor(q("""
        select coalesce(l.origin_state, '?') || '→' || coalesce(l.dest_state, '?') lane, count(*)::int loads, sum(l.revenue_cents)::bigint revenue_cents,
               sum(l.loaded_miles + coalesce(ch.deadhead_miles, 0)) miles
          from valid_loads l join trucks t on t.id = l.truck_id and t.ownership = 'company' left join load_chain ch on ch.load_id = l.id
         where l.pu_date > current_date - 90 and l.pu_date <= current_date and l.loaded_miles > 0 and l.revenue_cents > 0 and l.dispatch_status <> 'cancelled'
         group by 1"""), floor and floor["total"])
    return found


def run(conn) -> dict:
    found = collect(conn)
    keys = []
    for x in found:
        keys.append(x["key"])
        conn.execute("""
            insert into insights (kind, category, severity, title, body, evidence, amount_cents, is_estimate, link, truck_id, person_id, dedupe_key)
            values (%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s,%s)
            on conflict (org_id, dedupe_key) do update set
              severity = excluded.severity, title = excluded.title, body = excluded.body, evidence = excluded.evidence,
              amount_cents = excluded.amount_cents, is_estimate = excluded.is_estimate, last_seen = now(),
              status = case when insights.status = 'resolved' then 'open' else insights.status end
            where (insights.title, insights.body, insights.severity, insights.status) is distinct from (excluded.title, excluded.body, excluded.severity, 'open')
               or insights.last_seen < now() - interval '6 hours'""",
            (x["kind"], x["category"], x["severity"], x["title"][:300], x.get("body"), json.dumps(x.get("evidence", {}), default=str),
             x.get("amount_cents"), x.get("is_estimate", True), x.get("link"), x.get("truck_id"), x.get("person_id"), x["key"]))
    # findings that are no longer true close themselves (dismissed ones stay dismissed)
    gone = conn.execute("""update insights set status = 'resolved', closed_at = now()
                            where status = 'open' and not (dedupe_key = any(%s)) returning id""", (keys,)).fetchall()
    # Dispatch suggestions read these instead of recomputing 90 days of history each time
    conn.execute("select app.refresh_truck_performance(90)")
    floor = cost_floor(conn)            # the AI inbox and the load form compare new rates with this (app.rate_check)
    conn.execute("delete from cost_floor")
    if floor:
        conn.execute("insert into cost_floor (per_loaded_mile_cents, per_total_mile_cents, miles, months) values (%s, %s, %s, %s)",
                     (round(floor["loaded"], 2), round(floor["total"], 2), floor["miles"], floor["months"]))
    conn.commit()
    by_kind: dict[str, int] = {}
    for x in found:
        by_kind[x["kind"]] = by_kind.get(x["kind"], 0) + 1
    return {"insights": len(found), "resolved": len(gone), **by_kind}
