"""Load data for a pay period, build drafts with the engine, save them for review.

One settlement per person, per company, per period. A person who hauls loads booked under a second company gets a separate
settlement from that company (its own payer on the 1099), without the truck's costs, which stay with the truck's company.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from .engine import Assignment, Line, Load, Override, RecurringCost, build


def _dec(v) -> Decimal | None:
    return None if v is None else Decimal(v)


def _place(city, state) -> str:
    return ", ".join(x for x in (city, state) if x)


def _people(conn, entity_id: int, start: date, end: date) -> list[dict]:
    """Assigned to one of the company's trucks in the period, or paid for one of the company's loads (fill-ins, borrowed trucks, released holds)."""
    return conn.execute(
        """select p.id, p.full_name, p.role, p.entity_id, e.short_name home from people p left join entities e on e.id = p.entity_id
            where p.id in (select a.person_id from truck_assignments a join trucks t on t.id = a.truck_id
                            where t.entity_id = %(ent)s and a.start_date <= %(end)s and coalesce(a.end_date, 'infinity') >= %(start)s)
               or p.id in (select lp.person_id from load_payees lp join valid_loads l on l.id = lp.load_id
                            where l.entity_id = %(ent)s and l.pu_date <= %(end)s and (l.pu_date >= %(start)s or (l.pod_hold_pay and l.pod_verified
                              and not exists (select 1 from settlement_lines sl join settlements s on s.id = sl.settlement_id
                                               where sl.load_id = l.id and s.person_id = lp.person_id and s.status <> 'void'))))
            order by p.full_name""", {"ent": entity_id, "start": start, "end": end}).fetchall()


def _loads(conn, person_id: int, entity_id: int, start: date, end: date) -> tuple[list[Load], list[Assignment]]:
    """This person's loads, and one-day assignments for the loads where they filled in on someone else's truck."""
    rows = conn.execute(
        """select x.* from (
             select l.id, l.truck_id, l.pu_date, l.revenue_cents, l.status, l.trip_id, l.load_number, l.origin_city, l.origin_state,
                    l.dest_city, l.dest_state, l.load_count_in_trip, l.rate_verified, l.loaded_miles, l.pod_hold_pay, l.pod_verified,
                    lp.is_fill_in, t.percent, t.basis, t.rate_cents, coalesce(t.extra_stop_cents, 0) extra_stop_cents,
                    (select count(*)::int from load_stops s where s.load_id = l.id) stops,
                    exists (select 1 from settlement_lines sl join settlements s on s.id = sl.settlement_id
                             where sl.load_id = l.id and s.person_id = lp.person_id and s.status <> 'void') settled_before
               from loads l join load_payees lp on lp.load_id = l.id and lp.person_id = %(p)s
               left join pay_tiers t on t.id = lp.pay_tier_id
               left join import_batches b on b.id = l.batch_id
              where l.entity_id = %(ent)s and l.pu_date <= %(end)s and (l.pu_date >= %(start)s or l.pod_hold_pay) and b.voided_at is null
                and not exists (select 1 from loads c where c.corrects_id = l.id)) x
            -- from earlier periods: only loads that were held for a POD, have it now, and were never paid
            where x.pu_date >= %(start)s or (x.pod_verified and not x.settled_before)""",
        {"p": person_id, "ent": entity_id, "start": start, "end": end}).fetchall()
    loads = [Load(r["id"], r["truck_id"], r["pu_date"], r["revenue_cents"], r["status"], r["trip_id"] or r["load_number"] or str(r["id"]),
                  _place(r["origin_city"], r["origin_state"]), _place(r["dest_city"], r["dest_state"]), r["load_count_in_trip"],
                  r["rate_verified"], r["settled_before"], r["loaded_miles"], r["pod_hold_pay"] and not r["pod_verified"],
                  max(0, int(r["stops"] or 0) - 2)) for r in rows]
    fill = [Assignment(r["truck_id"], "solo", _dec(r["percent"]), "none", r["pu_date"], r["pu_date"], r["basis"] or "percent", _dec(r["rate_cents"]), int(r["extra_stop_cents"] or 0))
            for r in rows if r["is_fill_in"]]
    return loads, fill


def _recurring(conn, person_id: int, trucks: list[int], start: date, end: date) -> list[RecurringCost]:
    # Escrow held so far counts other periods only, so both partners of a team get the same deduction when drafted one after the other
    return [RecurringCost(r["id"], r["type"], r["amount_cents"], r["frequency"], r["start_date"], r["end_date"],
                          r["type"].replace("_", " ").replace("ifta eld", "IFTA/ELD").title(), r["target_cap_cents"], int(r["taken"])) for r in conn.execute(
        """select rc.*, coalesce((select round(sum(case when s.team_split then sl.amount_cents / 2.0 else sl.amount_cents end))
                                    from settlement_lines sl join settlements s on s.id = sl.settlement_id
                                   where sl.recurring_cost_id = rc.id and sl.type = 'deduction' and s.status <> 'void'
                                     and coalesce(sl.confirm_state, 'confirmed') <> 'waived'
                                     and not (s.period_start = %s and s.period_end = %s)), 0) taken
             from recurring_costs rc where rc.charge_to = 'owner' and rc.truck_id = any(%s) and (rc.person_id is null or rc.person_id = %s)
            order by rc.id""", (start, end, trucks, person_id)).fetchall()]


def _fuel(conn, trucks: list[int], start: date, end: date) -> tuple[int | None, str]:
    st = conn.execute(
        """select sum(fs.total_due_cents) c from fuel_statements fs join fuel_cards fc on lower(fc.provider) = lower(fs.provider)
             and fc.last4 = fs.card_last4 and fc.truck_id = any(%s) where fs.period_start = %s and fs.period_end = %s""",
        (trucks, start, end)).fetchone()
    if st and st["c"]:
        return int(st["c"]), "Provider statement “Total Amount Due”"
    tx = conn.execute(
        """select sum(f.amount_cents) c from fuel_tx f left join import_batches b on b.id = f.batch_id
            where f.truck_id = any(%s) and b.voided_at is null and (f.ts at time zone 'America/Chicago')::date between %s and %s""",
        (trucks, start, end)).fetchone()
    return (int(tx["c"]) if tx and tx["c"] else None), "Sum of card transactions — check against the provider's Total Amount Due"


def _carryover(conn, person_id: int, entity_id: int) -> int:
    """What this company's earlier negative settlements left unpaid, minus what is already being collected on an open draft."""
    return int(conn.execute(
        """select coalesce((select sum(pl.amount_cents) from person_ledger pl join settlements s on s.id = pl.settlement_id
                             where pl.person_id = %(p)s and pl.origin = 'carryover' and s.entity_id = %(e)s), 0)
                - coalesce((select sum(sl.amount_cents) from settlement_lines sl join settlements s on s.id = sl.settlement_id
                             where s.person_id = %(p)s and s.entity_id = %(e)s and s.status in ('draft','reviewed')
                               and sl.origin = 'carryover' and coalesce(sl.confirm_state, 'confirmed') <> 'waived'), 0) c""",
        {"p": person_id, "e": entity_id}).fetchone()["c"])


def _reimbursements(conn, person_id: int, load_ids: list[int]) -> list[Line]:
    """The driver paid for something on a load (lumper, tolls…) and it's marked to reimburse. With two people on the
    load it goes to the one named on the load (else a driver, else the first payee), never to both."""
    if not load_ids:
        return []
    rows = conn.execute(
        """select e.kind, e.amount_cents, coalesce(l.load_number, l.trip_id) ref from load_expenses e join loads l on l.id = e.load_id
            where e.reimburse and l.id = any(%s)
              and %s = (select x.person_id from load_payees x where x.load_id = l.id
                         order by (x.person_id = l.person_id) desc nulls last, (x.role = 'driver') desc, x.person_id limit 1)
            order by e.id""", (load_ids, person_id)).fetchall()
    return [Line("addition", f"Reimburse {r['kind']} (load {r['ref']})", int(r["amount_cents"])) for r in rows]


def draft_run(conn, entity_id: int, start: date, end: date) -> dict:
    ent = conn.execute("select * from entities where id = %s", (entity_id,)).fetchone()
    if not ent:
        return {"error": "Company not found"}
    run_id = conn.execute("select coalesce(max(run_id), 0) + 1 r from settlements").fetchone()["r"]
    made, skipped = [], []
    for p in _people(conn, entity_id, start, end):
        exists = conn.execute(
            """select id from settlements where person_id = %s and entity_id = %s and period_start = %s and period_end = %s and status <> 'void'""",
            (p["id"], entity_id, start, end)).fetchone()
        if exists:
            skipped.append({"person": p["full_name"], "reason": "already has a settlement for this period", "id": exists["id"]})
            continue
        loads, fill_in = _loads(conn, p["id"], entity_id, start, end)
        arows = conn.execute(
            """select a.truck_id, a.seat, t.percent, t.team_model, a.start_date, a.end_date, t.basis, t.rate_cents, coalesce(t.extra_stop_cents, 0) extra_stop_cents, tr.entity_id
                 from truck_assignments a join trucks tr on tr.id = a.truck_id left join pay_tiers t on t.id = a.pay_tier_id
                where a.person_id = %s and a.start_date <= %s order by a.start_date""", (p["id"], end)).fetchall()
        assignments = [Assignment(r["truck_id"], r["seat"], _dec(r["percent"]), r["team_model"] or "none", r["start_date"], r["end_date"],
                                  r["basis"] or "percent", _dec(r["rate_cents"]), int(r["extra_stop_cents"] or 0)) for r in arows]
        # Truck costs belong to the settlement of the truck's own company
        own_trucks = sorted({r["truck_id"] for r in arows if r["entity_id"] == entity_id and (r["end_date"] is None or r["end_date"] >= start)})
        overrides = [Override(_dec(r["percent"]), r["start_date"], r["end_date"], r["basis"], _dec(r["rate_cents"])) for r in conn.execute(
            "select percent, start_date, end_date, basis, rate_cents from person_pay_overrides where person_id = %s", (p["id"],)).fetchall()]
        is_owner = p["role"] == "owner" and bool(own_trucks)
        fuel_total, fuel_src = _fuel(conn, own_trucks, start, end) if is_owner else (None, "")
        prev = conn.execute(
            """select array_agg(sl.recurring_cost_id) ids from settlement_lines sl
                where sl.settlement_id = (select id from settlements where person_id = %s and entity_id = %s and period_end < %s and status <> 'void'
                                           order by period_end desc limit 1)
                  and sl.recurring_cost_id is not null and coalesce(sl.confirm_state,'confirmed') = 'confirmed'""",
            (p["id"], entity_id, start)).fetchone()
        carry = _carryover(conn, p["id"], entity_id)
        d = build(role=p["role"], period_start=start, period_end=end, tonu_enabled=ent["tonu_enabled"], assignments=fill_in + assignments,
                  loads=loads, overrides=overrides, recurring=_recurring(conn, p["id"], own_trucks, start, end) if is_owner else [],
                  fuel_total_cents=fuel_total, fuel_source=fuel_src, previous_recurring_ids=set(prev["ids"] or []), carryover_cents=carry)
        d.lines += _reimbursements(conn, p["id"], [x.load_id for x in d.lines if x.load_id])
        if carry < 0:
            d.flags.append(f"${-carry / 100:,.2f} was collected for an earlier negative settlement that has since been voided — add it back if it's owed")
        if p["entity_id"] and p["entity_id"] != entity_id:
            d.flags.append(f"Home company is {p['home']}: loads booked under {ent['short_name']} are on this separate settlement")
        if fill_in:
            d.flags.append(f"Fill-in: {len(fill_in)} load(s) on a truck this person isn't assigned to, at their own pay rate")
        if not any(l.type == "load" or (l.type == "deduction" and l.origin is None) for l in d.lines):
            held = [f for f in d.flags if f.startswith(("Hold:", "Trip "))]
            skipped.append({"person": p["full_name"], "reason": "; ".join(held) or "no loads or deductions in this period"})
            continue
        paid = {l.load_id for l in d.lines if l.load_id}
        trucks = sorted({l.truck_id for l in loads if l.id in paid and l.truck_id is not None} or own_trucks)
        if not trucks:
            skipped.append({"person": p["full_name"], "reason": "no truck linked to loads or assignment"})
            continue
        main_truck = max(trucks, key=lambda t: sum(l.revenue_cents for l in loads if l.id in paid and l.truck_id == t))
        s = conn.execute(
            """insert into settlements (run_id, person_id, truck_id, entity_id, period_start, period_end, gross_cents, tier_percent,
                                        pay_cents, additions_cents, deductions_cents, net_cents, team_split, review_notes, status, prepared_by)
               values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'draft',app.uid()) returning id""",
            (run_id, p["id"], main_truck, entity_id, start, end, d.gross_cents, d.tier_percent, d.pay_cents,
             d.additions_cents, d.deductions_cents, d.net_cents, d.team_split, "\n".join(dict.fromkeys(d.flags)) or None)).fetchone()
        for l in d.lines:
            conn.execute(
                """insert into settlement_lines (settlement_id, type, load_id, recurring_cost_id, label, amount_cents, tier_percent, confirm_state, note, pay_cents, origin)
                   values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (s["id"], l.type, l.load_id, l.recurring_cost_id, l.label, l.amount_cents, l.tier_percent, l.confirm_state, l.note, l.pay_cents, l.origin))
        made.append({"person": p["full_name"], "id": s["id"], "net_cents": d.net_cents, "flags": d.flags})
    conn.commit()
    return {"run_id": run_id, "created": len(made), "drafts": made, "skipped": skipped}
