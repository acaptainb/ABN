"""The first day: a year of files goes in before everything is set up. The company must get a short list of things to do, not a flood."""
from datetime import date, timedelta

from ingest import insights
from ingest.rules import run_rules
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401
from ingest.tests.test_imports_db import HEAD, go  # noqa: F401


def test_first_import_is_calm(db, go):  # noqa: F811
    T = date.today()
    days = [T - timedelta(days=n) for n in range(75, 2, -3)]
    fuel = "Card Number,Date,City,State,Item,Gallons,Amount\n" + "".join(
        f"{card},{d:%m/%d/%Y},Joliet,IL,Diesel,{110 + i % 7},{440 + i % 9}.10\n" for i, d in enumerate(days) for card in ("4001", "4002", "4003"))
    assert go("tcs", fuel)["errors"] == 0
    loads = HEAD + "".join(f"FI-{i},T40 Broker,,{d:%m/%d/%Y},Joliet,IL,{d + timedelta(days=1):%m/%d/%Y},Dallas,TX,900,2600,T24-1,T24 Anna\n" for i, d in enumerate(days))
    assert go("loads_manual", loads, entity_id=db.ent)["errors"] == 0
    before = {r["id"] for r in db.q("select id from alerts")}
    for m in sorted({f"{d:%Y-%m}" for d in days}):
        run_rules(db.c, m)
    new = [r for r in db.q("select id, rule_code, title, truck_id, evidence from alerts") if r["id"] not in before]
    mine = [r for r in new if "····400" in r["title"] or r["truck_id"] in (db.t1, db.t2)]
    assert {r["rule_code"] for r in mine} <= {"F6"}, [r["title"] for r in mine]
    assert len(mine) <= 3 * len({f"{d:%Y-%m}" for d in days})                   # one per unlinked card and month, for 75 fills
    found = [x for x in insights.collect(db.c) if x.get("truck_id") in (db.t1, db.t2)]
    assert [x for x in found if x["kind"] in ("off_hours_fuel", "card_cluster", "profit_change")] == [], [x["title"] for x in found]
