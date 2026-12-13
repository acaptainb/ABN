"""Migration 0043: pay per person, company and payment year. Rolled back; see test_db_0024."""
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401


def settle(db, person, pay, add=0, ded=0, net=None, paid="2031-01-05", entity=None, status="paid", split=False, end="2030-12-29"):  # noqa: F811
    return db.v("""insert into settlements (person_id, truck_id, entity_id, period_start, period_end, gross_cents, tier_percent, pay_cents, additions_cents, deductions_cents, net_cents, team_split, status, paid_at)
                   values (%s, %s, %s, %s::date - 6, %s, %s, 30, %s, %s, %s, %s, %s, %s, %s) returning id""",
                person, db.t1, entity or db.ent, end, end, pay * 3, pay, add, ded, pay + add - ded if net is None else net, split, status, paid)


def test_by_payment_year_company_and_person(db):  # noqa: F811
    other = db.v("insert into entities (name, short_name) values ('T43 Two', 'T43') returning id")
    twin = db.person("T24 Anna")                                                                     # same name, another person
    settle(db, db.anna, 100_000, 5_000, 20_000)                                                      # worked in December, paid in January
    settle(db, db.anna, 50_000, paid="2030-12-20", end="2030-12-15")
    settle(db, db.anna, 30_000, entity=other)
    settle(db, db.anna, 70_000, status="approved", paid=None, end="2031-01-19")
    settle(db, twin, 9_000)
    got = [(r["company"], r["person_id"], r["pay_cents"], r["additions_cents"], r["deductions_cents"], r["net_cents"]) for r in
           db.q("select * from contractor_year where year = 2031 and person_id = any(%s) order by company, person_id", [db.anna, twin])]
    assert got == [("T24 LLC", db.anna, 100_000, 5_000, 20_000, 85_000), ("T24 LLC", twin, 9_000, 0, 0, 9_000), ("T43 Two", db.anna, 30_000, 0, 0, 30_000)]
    assert db.v("select net_cents from contractor_year where year = 2030 and person_id = %s", db.anna) == 50_000


def test_owner_team_counts_each_half(db):  # noqa: F811
    """Both partners' settlements show the whole team's pay; each was paid half of what was left."""
    for p in (db.anna, db.bob):
        settle(db, p, 1_000_001, ded=200_000, net=400_001, split=True)
    rows = db.q("select pay_cents, additions_cents, deductions_cents, net_cents from contractor_year where year = 2031 and person_id = any(%s)", [db.anna, db.bob])
    assert len(rows) == 2 and all(r["net_cents"] == 400_001 and r["pay_cents"] == 500_001 and r["pay_cents"] + r["additions_cents"] - r["deductions_cents"] == r["net_cents"] for r in rows)
