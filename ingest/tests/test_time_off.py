"""Migration 0060: driver days off. Rolled back; see test_db_0024."""
from datetime import date, timedelta

from ingest import telegram_bot as tb
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401
from ingest.tests.test_safety import act_as, user
from ingest.tests.test_telegram import DRIVER, phone  # noqa: F401

T = date.today()
d = lambda n: T + timedelta(days=n)  # noqa: E731


def off(f, person, a, b, status="approved", **kw):
    cols = {"person_id": person, "from_on": a, "to_on": b, "status": status, **kw}
    return f.v(f"insert into driver_time_off ({','.join(cols)}) values ({','.join(['%s'] * len(cols))}) returning id", *cols.values())


def warnings(f, pu, de, truck=None, person=None):
    return f.v("select app.assignment_check(%s, %s, %s, %s)", truck, person, pu, de)["warnings"]


def test_driver_asks_office_answers(db):  # noqa: F811
    anna = user(db, "{portal.view}", db.anna)
    bob = off(db, db.bob, d(1), d(2))
    act_as(db, anna)
    i = db.v("select app.request_time_off(%s, %s, 'home', 'Daughter''s birthday')", d(5), d(7))
    assert [r["id"] for r in db.q("select id from driver_time_off")] == [i]                        # only my own
    assert "already asked" in db.fails("select app.request_time_off(%s, %s, 'home', null)", d(7), d(9))
    assert "already over" in db.fails("select app.request_time_off(%s, %s, 'home', null)", d(-3), d(1))
    assert "last day" in db.fails("select app.request_time_off(%s, %s, 'home', null)", d(9), d(8))
    assert "can't be cancelled" in db.fails("select app.cancel_time_off(%s)", bob)                  # someone else's
    db.c.execute("update driver_time_off set status = 'approved' where id = %s", (i,))
    assert db.v("select status from driver_time_off where id = %s", i) == "requested"               # can't approve my own
    act_as(db, db.owner)
    assert "asks for days off" in db.v("select title from notifications where dedupe_key = %s", f"off:{i}")
    db.c.execute("update driver_time_off set status = 'approved', answer = 'Enjoy' where id = %s", (i,))
    assert db.v("select decided_by from driver_time_off where id = %s", i) == db.owner
    assert "permission denied" in db.fails("update driver_time_off set from_on = %s where id = %s", d(6), i)
    act_as(db, anna)
    assert db.q("select title, body from notifications")[0]["title"].endswith("approved")
    db.c.execute("select app.cancel_time_off(%s)", (i,))
    act_as(db, db.owner)
    assert "can work after all" in db.v("select title from notifications where dedupe_key = %s", f"off:{i}")
    assert "closed" in db.fails("update driver_time_off set status = 'approved' where id = %s", i)


def test_planning_warns_but_does_not_block(db):  # noqa: F811
    db.c.execute("update truck_assignments set start_date = '2025-01-01' where truck_id = any(%s)", ([db.t1, db.t2],))
    i = off(db, db.anna, d(5), d(7))
    for pu, de, hit in ((d(3), d(4), False), (d(3), d(5), True), (d(6), d(6), True), (d(7), d(9), True), (d(8), d(9), False)):
        assert any("T24 Anna is off" in w for w in warnings(db, pu, de, db.t1, db.anna)) is hit, (pu, de)
    assert any("is off" in w for w in warnings(db, d(6), d(6), db.t1))                              # only the truck chosen: its regular driver
    assert not any("is off" in w for w in warnings(db, d(6), d(6), db.t1, db.bob))                  # someone else drives
    load = db.load(None, None, 100_000, pu=d(6), de=d(6), status="new")
    s = {r["unit_no"]: r for r in db.q("select * from app.suggest_trucks(%s)", load)}
    assert any("T24 Anna is off" in w for w in s["T24-1"]["warnings"]) and not any("off" in w for w in s["T24-2"]["warnings"])
    db.c.execute("update loads set truck_id = %s, person_id = %s, dispatch_status = 'assigned' where id = %s", (db.t1, db.anna, load))
    db.c.execute("update driver_time_off set status = 'cancelled' where id = %s", (i,))
    assert not any("off" in w for w in warnings(db, d(6), d(6), db.t1, db.anna))


def test_answer_in_telegram(phone):  # noqa: F811
    f = phone.f
    phone.link(f.anna)
    phone.tap(tb.LangCb(lang="en").pack())
    i = off(f, f.anna, date(2031, 3, 10), date(2031, 3, 12), "requested")
    assert phone.outbox() == {}
    f.c.execute("update driver_time_off set status = 'declined', answer = 'Too many are off that week' where id = %s", (i,))
    assert phone.outbox() == {DRIVER: "❌ Your days off were not approved: Mar 10 – Mar 12\nToo many are off that week"}
    phone.tap(tb.LangCb(lang="tg").pack())
    off(f, f.anna, date(2031, 4, 1), date(2031, 4, 1))
    assert phone.outbox()[DRIVER].endswith("01.04")
