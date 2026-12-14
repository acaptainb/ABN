"""Migration 0048: accidents, roadside inspections and their deadlines. Rolled back; see test_db_0024."""
from datetime import date, datetime, timedelta, timezone

import psycopg
import pytest

from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

NOW = datetime.now(timezone.utc)
h = lambda n: timedelta(hours=n)  # noqa: E731


def accident(db, at=None, **kw):  # noqa: F811
    cols = {"occurred_at": at or NOW - h(1), "truck_id": db.t1, "person_id": db.anna, "city": "Gary", "state": "IN", "description": "Rear-ended at a light", **kw}
    return db.v(f"insert into accidents ({','.join(cols)}) values ({','.join(['%s'] * len(cols))}) returning id", *cols.values())


def todo(db, i, kind="accident"):  # noqa: F811
    return {r["item"]: r["overdue"] for r in db.q(f"select item, overdue from safety_todo where {kind}_id = %s", i)}


def user(db, perms, person=None):  # noqa: F811
    n = db.v("select count(*) from users")
    role = db.v("insert into roles (key, name, perms) values (%s, %s, %s) returning id", f"t48_{n}", f"T48 {n}", perms)
    return db.v("insert into users (name, email, role_id, person_id) values ('T48', %s, %s, %s) returning id", f"t48_{n}@example.test", role, person)


def act_as(db, uid):  # noqa: F811
    db.c.execute("select set_config('app.user_id', %s, true)", (str(uid),))


@pytest.mark.parametrize("facts,recordable,test", [
    ({}, False, False), ({"injuries": 1}, False, False), ({"driver_cited": True}, False, False),
    ({"fatalities": 1}, True, True), ({"fatalities": 1, "driver_cited": False}, True, True),
    ({"tow_away": True}, True, False), ({"tow_away": True, "driver_cited": False}, True, False), ({"tow_away": True, "driver_cited": True}, True, True),
    ({"injuries": 2, "medical_away": True, "driver_cited": True}, True, True)])
def test_table_of_382_303(db, facts, recordable, test):  # noqa: F811
    r = db.q("select dot_recordable, test_required from accidents where id = %s", accident(db, **facts))[0]
    assert (r["dot_recordable"], r["test_required"]) == (recordable, test)


def test_deadlines(db):  # noqa: F811
    assert todo(db, accident(db)) == {"preventable": False}
    a = accident(db, tow_away=True, preventable="no")
    assert todo(db, a) == {"ticket": False, "report": False}
    db.c.execute("update accidents set driver_cited = true where id = %s", (a,))
    assert todo(db, a) == {"alcohol": False, "drug": False, "report": False}
    db.c.execute("update accidents set occurred_at = %s where id = %s", (NOW - h(9), a))
    assert todo(db, a)["alcohol"] and not todo(db, a)["drug"]
    db.c.execute("update accidents set alcohol_test_at = %s, drug_test_at = %s where id = %s", (NOW - h(6), NOW - h(6), a))
    assert "alcohol" in todo(db, a) and "drug" not in todo(db, a)                    # 3 hours after: the reason must be on file
    db.c.execute("update accidents set test_note = 'Hospital had no collector until 11 pm' where id = %s", (a,))
    assert todo(db, a) == {"report": False}
    db.c.execute("""insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, accident_id)
                    values ('company', 'accident_report', 't', 'f', 'application/pdf', 1, 'x', 'x', %s)""", (a,))
    assert todo(db, a) == {}


def test_register_and_void(db):  # noqa: F811
    a, old, small = accident(db, tow_away=True), accident(db, at=NOW - timedelta(days=1200), tow_away=True), accident(db)
    reg = [r for r in db.q("select * from accident_register where entity_id = %s", db.ent)]
    assert [r["id"] for r in reg] == [a] and reg[0]["driver"] == "T24 Anna" and old and small
    assert db.fails("delete from accidents where id = %s", a)
    db.c.execute("update accidents set void_reason = 'Entered twice' where id = %s", (a,))
    assert db.v("select count(*) from accident_register where entity_id = %s", db.ent) == 0 and todo(db, a) == {}


def test_impossible_facts(db):  # noqa: F811
    for bad in ({"medical_away": True}, {"occurred_at": NOW + h(30)}, {"alcohol_test_at": NOW - h(5)}, {"state": "Indiana"}):
        with pytest.raises(psycopg.errors.CheckViolation), db.c.transaction():
            accident(db, **bad)


def test_inspections(db):  # noqa: F811
    add = lambda day, person=db.anna, rep=None: db.v(  # noqa: E731
        "insert into roadside_inspections (inspected_on, state, truck_id, person_id, report_number) values (%s, 'OH', %s, %s, %s) returning id", day, db.t1, person, rep)
    clean, bad = add(date.today() - timedelta(days=40)), add(date.today() - timedelta(days=20), rep="OH123")
    viol = lambda i, **kw: db.v(  # noqa: E731
        "insert into inspection_violations (inspection_id, description, area, out_of_service) values (%s, 'x', %s, %s) returning id", i, kw.get("area", "vehicle"), kw.get("oos", False))
    viol(bad, area="driver")
    assert todo(db, bad, "inspection") == {}                                          # nothing on the truck to repair
    v = viol(bad, oos=True)
    assert todo(db, bad, "inspection") == {"certify": True} and todo(db, clean, "inspection") == {}
    accident(db, preventable="yes")
    r = db.q("select * from safety_by_subject where subject = 'truck' and subject_id = %s", db.t1)[0]
    assert (r["accidents"], r["preventable"], r["inspections"], r["clean"], r["violations"], r["out_of_service"], r["entity_id"]) == (1, 1, 2, 1, 2, 1, db.ent)
    db.c.execute("update inspection_violations set challenge = 'removed' where id = %s", (v,))
    assert db.v("select out_of_service from safety_by_subject where subject = 'driver' and subject_id = %s", db.anna) == 0
    db.c.execute("update roadside_inspections set certified_on = current_date where id = %s", (bad,))
    assert todo(db, bad, "inspection") == {}
    assert "report" in db.fails("insert into roadside_inspections (inspected_on, state, truck_id, report_number) values (current_date, 'OH', %s, 'oh123')", db.t1)


def test_driver_reports_from_the_phone(db):  # noqa: F811
    load = db.load(db.t1, db.anna, 100_000, pu=date.today(), de=date.today(), status="in_transit")
    db.c.execute("update truck_assignments set start_date = '2025-01-01' where truck_id = %s", (db.t1,))
    driver, dispatcher, viewer = user(db, "{portal.view}", db.anna), user(db, "{dispatch.view,dispatch.edit,fleet.view}"), user(db, "{reports.view}")
    act_as(db, driver)
    a = db.v("select app.report_accident('Car hit my trailer', false, true, 'I-80 mile 12', 41.1, -87.2)")
    assert db.v("select app.report_accident('One person hurt', true, false, null)") == a    # second message, same accident
    assert db.q("select id from accidents") == []                                     # the office's file, not the driver's
    act_as(db, dispatcher)
    r = db.q("select * from accidents where id = %s", a)[0]
    assert (r["truck_id"], r["load_id"], r["person_id"], r["source"], r["tow_away"], r["injuries"], r["entity_id"]) == (db.t1, load, db.anna, "driver", True, 1, db.ent)
    assert "Car hit" in r["description"] and "One person hurt" in r["description"] and "41.1" in r["notes"]
    assert db.v("select count(*) from notifications where kind = 'safety' and severity = 'high'") == 1
    assert accident(db)                                                               # dispatch may write one down …
    db.c.execute("update accidents set preventable = 'no' where id = %s", (a,))       # … but not change the file
    assert db.v("select preventable from accidents where id = %s", a) == "undecided"
    act_as(db, viewer)
    assert db.q("select id from accidents") == [] and db.q("select item from safety_todo") == []
    assert "Only drivers" in db.fails("select app.report_accident('x y z', false, false, null)")


def test_reminders_once(db):  # noqa: F811
    a = accident(db, tow_away=True, driver_cited=True)
    accident(db, at=NOW - timedelta(days=400), tow_away=True, driver_cited=True)      # old history: no alarm
    db.c.execute("select app.run_safety()")
    got = db.q("select dedupe_key, severity from notifications where user_id = %s and dedupe_key like 'safety:%%' and link = %s", db.owner, f"/safety/accidents/{a}")
    assert sorted(r["dedupe_key"].split(":")[1] for r in got) == ["alcohol", "drug"] and {r["severity"] for r in got} == {"high"}
    assert db.v("select app.run_safety()") == 0
