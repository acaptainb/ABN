"""Migration 0045: budgets. Rolled back; see test_db_0024."""
from datetime import date

from ingest.insights import over_budget
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401


def test_amount_holds_until_a_newer_one_and_matches_the_pnl(db):  # noqa: F811
    add = "insert into budgets (entity_id, bucket, from_month, amount_cents) values (%s, %s, %s, %s)"
    db.c.execute(add, (db.ent, "repairs", "2025-01-01", 100_000))
    db.c.execute(add, (db.ent, "repairs", "2025-03-01", 250_000))
    db.bank(-90_000, "Repairs & Maintenance", truck_id=db.t1, posted_date=date(2025, 2, 10))
    db.bank(-300_000, "Repairs & Maintenance", truck_id=db.t1, posted_date=date(2025, 3, 10))
    got = {f"{r['month']:%Y-%m}": r for r in db.q("select * from budget_vs_actual where entity_id = %s and bucket = 'repairs'", db.ent)}
    assert [(got[m]["budget_cents"], got[m]["actual_cents"]) for m in ("2025-01", "2025-02", "2025-03", "2025-04")] == [(100_000, 0), (100_000, 90_000), (250_000, 300_000), (250_000, 0)]
    assert (float(got["2025-02"]["used_pct"]), got["2025-03"]["left_cents"], got["2025-03"]["expected_cents"]) == (90.0, -50_000, 300_000)
    pnl = db.v("select repairs_cents from entity_month_pnl where entity_id = %s and month = '2025-03-01'", db.ent)
    assert pnl == got["2025-03"]["actual_cents"]


def test_warnings():
    row = dict(month=date(2026, 11, 1), entity_id=1, company="X", bucket="fuel", budget_cents=100_000, actual_cents=60_000, expected_cents=95_000)
    assert over_budget([row]) == [] and over_budget([{**row, "budget_cents": 0}]) == []
    heading = over_budget([{**row, "expected_cents": 130_000}])
    assert "heading over" in heading[0]["title"] and heading[0]["is_estimate"] and heading[0]["amount_cents"] == 30_000
    over = over_budget([{**row, "actual_cents": 120_000, "expected_cents": 180_000}])
    assert "is over" in over[0]["title"] and not over[0]["is_estimate"] and over[0]["amount_cents"] == 20_000
