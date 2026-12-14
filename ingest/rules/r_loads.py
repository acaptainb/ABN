"""R1–R4 — loads vs. settlements."""
from .base import Alert, RuleContext


def detect_r1(rows: list[dict], params: dict) -> list[Alert]:
    return [Alert("R1", str(r["id"]), f"Load {r['trip_id']} ({r['pu_date']}) is in no settlement", truck_id=r["truck_id"],
                  person_id=r["person_id"], amount_cents=r["revenue_cents"], period_start=r["pu_date"],
                  evidence={"rows": [{k: r[k] for k in ("trip_id", "load_id", "pu_date", "revenue_cents", "dispatched_name")}]})
            for r in rows]


def detect_r2(rows: list[dict], params: dict) -> list[Alert]:
    return [Alert("R2", f"{r['settlement_id']}:{r['load_id']}", f"Load {r['trip_id']} paid to {r['paid_to']}, who wasn't on truck {r['unit_no']} that day",
                  truck_id=r["truck_id"], person_id=r["person_id"], amount_cents=r["revenue_cents"], period_start=r["pu_date"],
                  evidence={"settlement_id": r["settlement_id"], "rows": [{"trip_id": r["trip_id"], "pu_date": r["pu_date"], "paid_to": r["paid_to"], "assigned": r["assigned"]}]})
            for r in rows]


def detect_r3(rows: list[dict], params: dict) -> list[Alert]:
    return [Alert("R3", str(r["load_id"]), f"Multi-load trip {r['trip_id']} settled without a verified rate", truck_id=r["truck_id"],
                  person_id=r["person_id"], amount_cents=r["revenue_cents"], period_start=r["pu_date"],
                  evidence={"settlement_id": r["settlement_id"], "rows": [{"trip_id": r["trip_id"], "loads_in_trip": r["load_count_in_trip"], "revenue_cents": r["revenue_cents"]}]})
            for r in rows]


def detect_r4(rows: list[dict], params: dict) -> list[Alert]:
    return [Alert("R4", f"{r['load_id']}:{r['settlements']}", f"Load {r['trip_id']} is in {len(r['settlements'])} settlements",
                  truck_id=r["truck_id"], amount_cents=r["revenue_cents"], period_start=r["pu_date"],
                  evidence={"settlement_ids": r["settlements"]})
            for r in rows]


def load_r1(ctx: RuleContext, params: dict):
    # Only from the first settlement made in ABN for that company: loads before it were paid outside ABN, and imported history would all fire.
    return ctx.q("""select l.id, coalesce(l.load_number, l.trip_id, '#' || l.id::text) trip_id, l.load_id, l.pu_date, l.revenue_cents, l.truck_id, l.person_id, l.dispatched_name
                      from valid_loads l
                     where l.pu_date between %(start)s and %(end)s and l.revenue_cents > 0
                       and not (l.pod_hold_pay and not l.pod_verified)   -- held on purpose until the POD is in
                       and l.pu_date < current_date - %(grace)s::int
                       and l.pu_date >= (select min(s.period_start) from settlements s where s.entity_id = l.entity_id and s.status <> 'void')
                       and exists (select 1 from settlements s where s.entity_id = l.entity_id and s.status <> 'void' and s.period_end >= l.pu_date)
                       and not exists (select 1 from settlement_lines sl join settlements s on s.id = sl.settlement_id
                                        where sl.load_id = l.id and s.status <> 'void')""", {"grace": int(params.get("grace_days", 21))})


def load_r2(ctx: RuleContext):
    return ctx.q("""select s.id settlement_id, l.id load_id, coalesce(l.load_number, l.trip_id, '#' || l.id::text) trip_id, l.pu_date, l.revenue_cents, l.truck_id, t.unit_no, s.person_id, p.full_name paid_to,
                           (select string_agg(x.full_name, ', ') from load_payees lp join people x on x.id = lp.person_id where lp.load_id = l.id) assigned
                      from settlement_lines sl join settlements s on s.id = sl.settlement_id and s.status <> 'void'
                      join loads l on l.id = sl.load_id join trucks t on t.id = l.truck_id join people p on p.id = s.person_id
                     where l.pu_date between %(start)s and %(end)s
                       and not exists (select 1 from load_payees x where x.load_id = l.id and x.person_id = s.person_id)""")


def load_r3(ctx: RuleContext):
    return ctx.q("""select s.id settlement_id, l.id load_id, coalesce(l.load_number, l.trip_id, '#' || l.id::text) trip_id, l.pu_date, l.revenue_cents, l.truck_id, s.person_id, l.load_count_in_trip
                      from settlement_lines sl join settlements s on s.id = sl.settlement_id and s.status <> 'void'
                      join loads l on l.id = sl.load_id
                     where l.pu_date between %(start)s and %(end)s and coalesce(l.load_count_in_trip, 1) > 1 and not l.rate_verified""")


def load_r4(ctx: RuleContext):
    # The same load in two settlements is fine for a driver team (each driver is paid on combined gross),
    # so count settlements per load per person.
    return ctx.q("""select l.id load_id, coalesce(l.load_number, l.trip_id, '#' || l.id::text) trip_id, l.pu_date, l.revenue_cents, l.truck_id, array_agg(s.id order by s.id) settlements
                      from settlement_lines sl join settlements s on s.id = sl.settlement_id and s.status <> 'void'
                      join loads l on l.id = sl.load_id
                     where l.pu_date between %(start)s - 60 and %(end)s
                     group by l.id, s.person_id having count(distinct s.id) > 1""")
