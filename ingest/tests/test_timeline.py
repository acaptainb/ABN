"""Migration 0063: one history per truck and driver, and document versions. Rolled back; see test_db_0024."""
from datetime import date, timedelta

from ingest import reports
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401
from ingest.tests.test_safety import accident, act_as, user

T = date.today()


def doc(f, **kw):
    cols = {"category": "truck", "doc_type": "insurance", "title": "Insurance", "file_name": "f", "mime": "application/pdf", "size_bytes": 1, "sha256": "x", "stored_path": "x", **kw}
    return f"insert into documents ({','.join(cols)}) values ({','.join(['%s'] * len(cols))}) returning id", list(cols.values())


def kinds(f, col, i):
    return sorted(r["kind"] for r in f.q(f"select kind from timeline where {col} = %s", i))


def test_each_role_sees_its_own_part(db):  # noqa: F811
    db.load(db.t1, db.anna, 100_000, pu=T, de=T)
    db.load(db.t1, db.anna, 100_000, pu=T, de=T, status="cancelled", trip_id="T63-c")
    accident(db)
    db.v("insert into service_records (truck_id, kind, title, opened_on, cost_cents) values (%s, 'tires', 'Two tires', %s, 80000) returning id", db.t1, T)
    db.v("insert into driver_time_off (person_id, from_on, to_on, status) values (%s, %s, %s, 'approved') returning id", db.anna, T, T)
    sql, a = doc(db, truck_id=db.t1)
    db.c.execute(sql, a)
    assert kinds(db, "truck_id", db.t1) == ["accident", "document", "load", "repair"] and kinds(db, "person_id", db.anna) == ["accident", "load", "time_off"]
    act_as(db, user(db, "{dispatch.view}"))
    assert kinds(db, "truck_id", db.t1) == ["load"] and kinds(db, "person_id", db.anna) == ["load", "time_off"]
    assert db.v("select amount_cents from timeline where kind = 'load' and truck_id = %s", db.t1) is None
    act_as(db, db.owner)
    act_as(db, user(db, "{portal.view}", db.bob))
    assert kinds(db, "truck_id", db.t1) == []


def test_new_version_replaces_the_old_paper(db):  # noqa: F811
    sql, a = doc(db, truck_id=db.t1)
    old = db.v(sql, *a)
    for wrong in ({"truck_id": db.t2}, {"truck_id": db.t1, "doc_type": "registration"}):
        sql, a = doc(db, replaces_id=old, **wrong)
        assert "same kind of paper" in db.fails(sql, *a)
    sql, a = doc(db, truck_id=db.t1, replaces_id=old, expires_on=T + timedelta(days=300))
    new = db.v(sql, *a)
    assert db.v("select archived from documents where id = %s", old) and not db.v("select archived from documents where id = %s", new)
    assert db.fails(sql, *a)                                                                     # only one successor
    assert db.v("select status from dot_file where subject = 'truck' and subject_id = %s and key = 'insurance'", db.t1) == "ok"


def test_morning_report_knows_days_off_and_safety(db):  # noqa: F811
    db.v("insert into driver_time_off (person_id, from_on, to_on, status) values (%s, %s, %s, 'approved') returning id", db.anna, T + timedelta(days=1), T + timedelta(days=3))
    accident(db, tow_away=True, driver_cited=True)
    out = {s["title"]: s["rows"] for s in reports.ops_daily(db.c, T, T)[2]}
    assert any(r[0] == "T24 Anna" and r[2] == "approved" for r in out["Drivers off (next 2 days)"])
    assert any("Alcohol test" in r[1] for r in out["Safety"])


def test_company_time_zone(db):  # noqa: F811
    for value, want in (('"America/New_York"', "America/New_York"), ('"Mars/Base"', "America/Chicago"), (None, "America/Chicago")):
        db.c.execute("delete from settings where key = 'timezone'")
        if value:
            db.c.execute("insert into settings (key, value) values ('timezone', %s::jsonb)", (value,))
        assert db.v("select app.org_tz()") == want
