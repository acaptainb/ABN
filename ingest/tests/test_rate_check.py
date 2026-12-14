"""Migration 0027: is a rate above break-even? Rolled back; see test_db_0024 for setup."""
from ingest.reader import run_checks
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

Q = "select * from app.rate_check(%s::bigint, %s::numeric, 'Testville', 'IL', 'Sampletown', 'TX')"


def setup(db, cents=150):  # noqa: F811
    db.c.execute("delete from cost_floor")
    db.c.execute("insert into cost_floor (per_loaded_mile_cents, per_total_mile_cents, miles, months) values (%s, %s, 90000, 'test')", (cents, cents * 0.9))


def test_rate_check(db):  # noqa: F811
    db.c.execute("delete from cost_floor")
    assert db.q(Q, 100_000, 1000) == []                         # costs not known yet: no opinion
    setup(db)
    r = db.q(Q, 100_000, 1000)[0]
    assert (r["covers_costs"], r["short_cents"], r["miles_from"]) == (False, 50_000, "given")
    assert db.q(Q, 150_000, 1000)[0]["covers_costs"] is True
    assert db.q(Q, 100_000, None) == []                         # never been there: no guess
    db.c.execute("""insert into loads (source, status, load_number, entity_id, truck_id, pu_date, revenue_cents, loaded_miles, origin_city, origin_state, dest_city, dest_state)
                    values ('dispatch', 'completed', 'RC-1', %s, %s, current_date, 200000, 800, 'Testville', 'IL', 'Sampletown', 'TX')""", (db.ent, db.t1))
    r = db.q(Q, 100_000, None)[0]
    assert (r["miles"], r["miles_from"], r["covers_costs"]) == (800, "past loads", False)


def test_the_inbox_warns_about_a_cheap_load(db):  # noqa: F811
    setup(db)
    doc = {"doc_kind": "rate_confirmation", "rate_total": 1000.0, "loaded_miles": 1000, "load_number": "RC-NEW", "evidence": [],
           "stops": [{"kind": "pickup", "city": "Testville", "state": "IL"}, {"kind": "delivery", "city": "Sampletown", "state": "TX"}]}
    c = next(x for x in run_checks(doc, "", db.c)[0] if x["name"] == "Rate covers your costs")
    assert c["ok"] is False and "$1.00 a mile" in c["detail"] and "$500 more" in c["detail"]
    doc["rate_total"] = None
    assert not any(x["name"] == "Rate covers your costs" for x in run_checks(doc, "", db.c)[0])
