"""D1 — recurring deduction present last period, missing this period. D2 — owner cost paid, not deducted."""
from .base import Alert, RuleContext


def detect_d1(rows: list[dict], params: dict) -> list[Alert]:
    return [Alert("D1", f"{r['settlement_id']}:{r['recurring_cost_id']}", f"{r['label']} was deducted last period but not this one",
                  person_id=r["person_id"], truck_id=r["truck_id"], amount_cents=r["amount_cents"], period_start=r["period_start"], period_end=r["period_end"],
                  evidence={"settlement_id": r["settlement_id"], "previous_settlement_id": r["prev_id"]})
            for r in rows]


def detect_d2(rows: list[dict], params: dict) -> list[Alert]:
    tol = float(params.get("tolerance_pct", 2)) / 100
    out = []
    for r in rows:
        owed = max(r["paid_chargeable_cents"], r["fuel_cents"] + r["expected_recurring_cents"])
        if owed > 0 and r["recovered_cents"] < owed * (1 - tol):
            short = owed - r["recovered_cents"]
            out.append(Alert("D2", f"{r['truck_id']}:{r['month']}", f"Truck {r['unit_no']}: owner costs {short / 100:,.0f} not deducted",
                             truck_id=r["truck_id"], amount_cents=short, period_start=r["month"],
                             evidence={"paid_on_owner_behalf_cents": r["paid_chargeable_cents"], "expected_recurring_cents": r["expected_recurring_cents"],
                                       "deducted_cents": r["recovered_cents"]}))
    return out


def load_d1(ctx: RuleContext):
    return ctx.q("""select s.id settlement_id, s.person_id, s.truck_id, s.period_start, s.period_end, prev.id prev_id,
                           pl.recurring_cost_id, pl.label, pl.amount_cents
                      from settlements s
                      join lateral (select p.* from settlements p where p.person_id = s.person_id and p.period_end < s.period_start
                                      and p.status <> 'void' order by p.period_end desc limit 1) prev on true
                      join settlement_lines pl on pl.settlement_id = prev.id and pl.type = 'deduction' and pl.recurring_cost_id is not null
                                              and coalesce(pl.confirm_state, 'confirmed') = 'confirmed'
                     where s.period_end between %(start)s and %(end)s and s.status <> 'void'
                       -- escrow that has reached its cap stops on purpose
                       and not exists (select 1 from recurring_costs rc join recurring_cost_taken k on k.recurring_cost_id = rc.id
                                        where rc.id = pl.recurring_cost_id and k.taken_cents >= rc.target_cap_cents)
                       and not exists (select 1 from settlement_lines x where x.settlement_id = s.id and x.recurring_cost_id = pl.recurring_cost_id
                                         and x.confirm_state in ('confirmed','waived'))""")


def load_d2(ctx: RuleContext):
    # From the first whole month with settlements made in ABN, and two weeks after the month: the last week's settlement comes later
    return ctx.q("""select o.*, p.fuel_cents from owner_recovery o join truck_month_pnl p on p.truck_id = o.truck_id and p.month = o.month
                     where o.month = %(start)s and o.month + interval '1 month 14 days' <= current_date
                       and o.month >= (select min(s.period_start) from settlements s where s.entity_id = o.entity_id and s.status <> 'void')""")
