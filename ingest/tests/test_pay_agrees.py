"""Driver pay is worked out twice: by the settlement engine (what people are paid) and by the database (profit reports).
Random weeks with every kind of pay must give the same cents for every load."""
import random
from datetime import date, timedelta

import pytest

from ingest.settlements.runner import draft_run
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

MON = date(2031, 3, 3)


@pytest.mark.parametrize("seed", range(12))
def test_settlement_pay_equals_report_pay(db, monkeypatch, seed):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)
    r = random.Random(seed)
    db.c.execute("delete from truck_assignments where truck_id in (%s, %s)", (db.t1, db.t2))

    def tier(i):
        basis = r.choice(["percent", "percent", "per_load", "per_mile"])
        return db.v("insert into pay_tiers (code, label, role, percent, basis, rate_cents, team_model) values (%s, %s, 'driver', %s, %s, %s, 'driver_independent') returning id", f"t41_{seed}_{i}", f"T41 {i}",
                    r.choice([17.5, 24, 30, 32.5, 33]) if basis == "percent" else None, basis,
                    {"percent": None, "per_load": r.randint(20_000, 90_000), "per_mile": r.choice([45, 52.5, 61.25, 70])}[basis])
    tiers = [tier(i) for i in range(4)]
    trucks = [db.truck(f"T41-{i}") for i in range(4)]
    drivers = [db.person(f"T41 Driver {i}") for i in range(8)]
    for i, t in enumerate(trucks):
        mid = MON + timedelta(days=r.randint(1, 5))
        a, b = drivers[2 * i], drivers[2 * i + 1]
        how = r.choice(["solo", "team", "handover", "raise"])
        add = "insert into truck_assignments (truck_id, person_id, seat, pay_tier_id, start_date, end_date) values (%s,%s,%s,%s,%s,%s)"
        if how == "team":
            db.c.execute(add, (t, a, "team_a", r.choice(tiers), "2031-01-01", None))
            db.c.execute(add, (t, b, "team_b", r.choice(tiers), "2031-01-01", None))
        else:
            db.c.execute(add, (t, a, "solo", r.choice(tiers), "2031-01-01", None if how == "solo" else mid))
            if how != "solo":
                db.c.execute(add, (t, b if how == "handover" else a, "solo", r.choice(tiers), mid + timedelta(days=1), None))
    for p in r.sample(drivers, 2):
        basis = r.choice(["percent", "per_load", "per_mile"])
        db.c.execute("insert into person_pay_overrides (person_id, percent, basis, rate_cents, start_date, end_date, reason) values (%s,%s,%s,%s,%s,%s,'t')",
                     (p, 35.25 if basis == "percent" else None, basis, None if basis == "percent" else 5_555.5 if basis == "per_load" else 58.75, MON + timedelta(days=2), MON + timedelta(days=4)))
    loads = [db.load(r.choice(trucks), r.choice([None, r.choice(drivers)]), r.randint(50_001, 399_999), pu=MON + timedelta(days=r.randint(0, 6)), de=MON + timedelta(days=7),
                     trip_id=f"T41-{seed}-{i}", loaded_miles=r.choice([None, 0, 333.3, 967, 1204.7])) for i in range(40)]
    draft_run(db.c, db.ent, MON, MON + timedelta(days=6))
    rows = db.q("""select l.id, lp.driver_pay_cents reports, coalesce((select sum(sl.pay_cents) from settlement_lines sl join settlements s on s.id = sl.settlement_id
                                                                      where sl.load_id = l.id and sl.type = 'load' and s.status <> 'void'), 0)::bigint settled
                     from loads l join load_pay lp on lp.load_id = l.id where l.id = any(%s)""", loads)
    assert len(rows) == 40 and [x for x in rows if x["reports"] != x["settled"]] == []
    assert sum(x["settled"] for x in rows) > 0


def test_load_profit_counts_extra_stop_pay_once(db, monkeypatch):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)
    tier = db.v("insert into pay_tiers (code, label, role, percent, team_model, extra_stop_cents) values ('t65', 'T65', 'driver', 30, 'none', 5000) returning id")
    truck, driver = db.truck("T65-1"), db.person("T65 Driver")
    db.assign(truck, driver, tier)
    db.c.execute("update entities set tonu_enabled = true where id = %s", (db.ent,))     # or a TONU isn't in load_profit at all
    done, tonu, fee = [db.load(truck, driver, 100_000, pu=MON, de=MON, trip_id=f"T65-{i}") for i in range(3)]
    db.c.execute("update loads set status = 'tonu' where id = %s", (tonu,))
    db.c.execute("update loads set status = 'canceled_paid' where id = %s", (fee,))

    def pay():
        return [db.v("select pay_cents from load_profit where load_id = %s", i) for i in (done, tonu, fee)]
    before = pay()
    for i in (done, tonu, fee):
        for seq, kind in enumerate(("pickup", "stop", "stop", "delivery"), 1):
            db.c.execute("insert into load_stops (load_id, seq, kind) values (%s, %s, %s)", (i, seq, kind))
    assert [a - b for a, b in zip(pay(), before)] == [10_000, 0, 0]

    draft_run(db.c, db.ent, MON, MON + timedelta(days=6))     # the settlement lines must not be added a second time
    assert [a - b for a, b in zip(pay(), before)] == [10_000, 0, 0]
    assert db.v("select sum(amount_cents)::bigint from settlement_lines where type = 'addition' and load_id = any(%s)", [done, tonu, fee]) == 10_000
