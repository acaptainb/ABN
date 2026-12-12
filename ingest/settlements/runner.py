"""Load data for a pay period, build drafts with the engine, save them for review."""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from .engine import Assignment, Load, Override, RecurringCost, build


def draft_run(conn, entity_id: int, start: date, end: date) -> dict:
    ent = conn.execute("select * from entities where id = %s", (entity_id,)).fetchone()
    if not ent:
        return {"error": "Company not found"}
    people = conn.execute(
        """select distinct p.id, p.full_name, p.role from people p
             join truck_assignments a on a.person_id = p.id
             join trucks t on t.id = a.truck_id
            where t.entity_id = %s and a.start_date <= %s and coalesce(a.end_date, 'infinity') >= %s""",
        (entity_id, end, start)).fetchall()
    run_id = conn.execute("select coalesce(max(run_id), 0) + 1 r from settlements").fetchone()["r"]
    made, skipped = [], []
    for p in people:
        exists = conn.execute(
            "select id from settlements where person_id = %s and period_start = %s and period_end = %s and status <> 'void'",
            (p["id"], start, end)).fetchone()
        if exists:
            skipped.append({"person": p["full_name"], "reason": "already has a settlement for this period", "id": exists["id"]})
            continue
        arows = conn.execute(
            """select a.truck_id, a.seat, t.percent, t.team_model, a.start_date, a.end_date, t.basis, t.rate_cents
                 from truck_assignments a join pay_tiers t on t.id = a.pay_tier_id
                where a.person_id = %s and a.start_date <= %s and coalesce(a.end_date, 'infinity') >= %s""",
            (p["id"], end, start)).fetchall()
        assignments = [Assignment(r["truck_id"], r["seat"], Decimal(r["percent"]) if r["percent"] is not None else None, r["team_model"],
                                  r["start_date"], r["end_date"], r["basis"], Decimal(r["rate_cents"]) if r["rate_cents"] is not None else None) for r in arows]
        trucks = sorted({a.truck_id for a in assignments})
        lrows = conn.execute(
            """select l.id, l.truck_id, l.pu_date, l.revenue_cents, l.status, l.trip_id, l.origin_city, l.origin_state,
                      l.dest_city, l.dest_state, l.load_count_in_trip, l.rate_verified, l.loaded_miles,
                      exists (select 1 from settlement_lines sl join settlements s on s.id = sl.settlement_id
                               where sl.load_id = l.id and s.person_id = %s and s.status <> 'void') settled_before
                 from loads l left join import_batches b on b.id = l.batch_id
                where l.truck_id = any(%s) and l.pu_date between %s and %s and b.voided_at is null
                  and not exists (select 1 from loads c where c.corrects_id = l.id)""",
            (p["id"], trucks, start, end)).fetchall()
        loads = [Load(r["id"], r["truck_id"], r["pu_date"], r["revenue_cents"], r["status"], r["trip_id"],
                      ", ".join(x for x in (r["origin_city"], r["origin_state"]) if x), ", ".join(x for x in (r["dest_city"], r["dest_state"]) if x),
                      r["load_count_in_trip"], r["rate_verified"], r["settled_before"], r["loaded_miles"]) for r in lrows]
        overrides = [Override(Decimal(r["percent"]) if r["percent"] is not None else None, r["start_date"], r["end_date"], r["basis"],
                              Decimal(r["rate_cents"]) if r["rate_cents"] is not None else None) for r in conn.execute(
            "select percent, start_date, end_date, basis, rate_cents from person_pay_overrides where person_id = %s", (p["id"],)).fetchall()]
        recurring = [RecurringCost(r["id"], r["type"], r["amount_cents"], r["frequency"], r["start_date"], r["end_date"],
                                   r["type"].replace("_", " ").replace("ifta eld", "IFTA/ELD").title()) for r in conn.execute(
            """select * from recurring_costs where charge_to = 'owner' and truck_id = any(%s)
                 and (person_id is null or person_id = %s)""", (trucks, p["id"])).fetchall()]
        fuel_total, fuel_src = None, ""
        if p["role"] == "owner":
            st = conn.execute(
                """select sum(fs.total_due_cents) c from fuel_statements fs join fuel_cards fc on lower(fc.provider) = lower(fs.provider)
                     and fc.last4 = fs.card_last4 and fc.truck_id = any(%s) where fs.period_start = %s and fs.period_end = %s""",
                (trucks, start, end)).fetchone()
            if st and st["c"]:
                fuel_total, fuel_src = int(st["c"]), "Provider statement “Total Amount Due”"
            else:
                tx = conn.execute(
                    """select sum(amount_cents) c from fuel_tx where truck_id = any(%s)
                         and (ts at time zone 'America/Chicago')::date between %s and %s""", (trucks, start, end)).fetchone()
                fuel_total = int(tx["c"]) if tx and tx["c"] else None
                fuel_src = "Sum of card transactions — check against the provider's Total Amount Due"
        prev = conn.execute(
            """select array_agg(sl.recurring_cost_id) ids from settlement_lines sl
                where sl.settlement_id = (select id from settlements where person_id = %s and period_end < %s and status <> 'void'
                                           order by period_end desc limit 1)
                  and sl.recurring_cost_id is not null and coalesce(sl.confirm_state,'confirmed') = 'confirmed'""",
            (p["id"], start)).fetchone()
        d = build(role=p["role"], period_start=start, period_end=end, tonu_enabled=ent["tonu_enabled"], assignments=assignments,
                  loads=loads, overrides=overrides, recurring=recurring, fuel_total_cents=fuel_total, fuel_source=fuel_src,
                  previous_recurring_ids=set(prev["ids"] or []))
        # Driver paid for something on a load (lumper, tolls…) and it's marked to reimburse → addition
        for r in conn.execute(
            """select e.id, e.kind, e.amount_cents, coalesce(l.load_number, l.trip_id) ref from load_expenses e join loads l on l.id = e.load_id
                where e.reimburse and l.id = any(%s)""", ([x.load_id for x in d.lines if x.load_id],)).fetchall():
            from .engine import Line
            d.lines.append(Line("addition", f"Reimburse {r['kind']} (load {r['ref']})", int(r["amount_cents"])))
        if not any(l.type == "load" for l in d.lines) and not d.deductions_cents:
            skipped.append({"person": p["full_name"], "reason": "no loads or deductions in this period"})
            continue
        main_truck = max(trucks, key=lambda t: sum(l.revenue_cents for l in loads if l.truck_id == t))
        s = conn.execute(
            """insert into settlements (run_id, person_id, truck_id, entity_id, period_start, period_end, gross_cents, tier_percent,
                                        pay_cents, additions_cents, deductions_cents, net_cents, status, prepared_by)
               values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'draft',app.uid()) returning id""",
            (run_id, p["id"], main_truck, entity_id, start, end, d.gross_cents, d.tier_percent, d.pay_cents,
             d.additions_cents, d.deductions_cents, d.net_cents)).fetchone()
        for l in d.lines:
            conn.execute(
                """insert into settlement_lines (settlement_id, type, load_id, recurring_cost_id, label, amount_cents, tier_percent, confirm_state, note, pay_cents)
                   values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (s["id"], l.type, l.load_id, l.recurring_cost_id, l.label, l.amount_cents, l.tier_percent, l.confirm_state, l.note, l.pay_cents))
        if d.net_override is not None:
            conn.execute("update settlements set team_split = true where id = %s", (s["id"],))
        if d.flags:
            conn.execute("update settlements set review_notes = %s where id = %s", ("\n".join(dict.fromkeys(d.flags)), s["id"]))
        made.append({"person": p["full_name"], "id": s["id"], "net_cents": d.net_cents, "flags": d.flags})
    conn.commit()
    return {"run_id": run_id, "created": len(made), "drafts": made, "skipped": skipped}
