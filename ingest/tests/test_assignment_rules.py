"""Migration 0040: no load for an expired CDL, medical card, registration, insurance or inspection. Rolled back; see test_db_0024."""
from datetime import date, timedelta

import psycopg
import pytest

from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

T = date.today()


def blocked(db, text, sql, *a):  # noqa: F811
    with pytest.raises(psycopg.errors.RaiseException, match=text), db.c.transaction():
        db.c.execute(sql, a)


def new_load(db, truck=None, person=None, pu=T + timedelta(days=1), days=1, status="new", **kw):  # noqa: F811
    return db.load(truck, person, 100_000, pu=pu, de=pu + timedelta(days=days), status=status, trip_id=f"T40-{db.v('select count(*) from loads')}", **kw)


ASSIGN = "update loads set truck_id = %s, person_id = %s, dispatch_status = 'assigned' where id = %s"


@pytest.mark.parametrize("table,col,word", [("people", "license_expires", "CDL"), ("people", "medical_card_expires", "medical card"), ("trucks", "registration_expires", "registration"),
                                             ("trucks", "insurance_expires", "insurance"), ("trucks", "inspection_expires", "annual inspection")])
def test_expired_blocks_and_valid_does_not(db, table, col, word):  # noqa: F811
    db.c.execute("update truck_assignments set start_date = %s where truck_id = %s", (T - timedelta(days=100), db.t1))
    who = db.anna if table == "people" else db.t1
    load = new_load(db)
    db.c.execute(f"update {table} set {col} = %s where id = %s", (T, who))                       # valid today, not on the pickup day
    blocked(db, word, ASSIGN, db.t1, db.anna, load)
    blocked(db, word, ASSIGN, db.t1, None, load)                                                  # the truck's regular driver counts too
    db.c.execute(f"update {table} set {col} = %s where id = %s", (T + timedelta(days=1), who))
    db.c.execute(ASSIGN, (db.t1, db.anna, load))
    warn = db.v("select app.assignment_check(%s, %s, %s, %s, %s)", db.t1, db.anna, T + timedelta(days=1), T + timedelta(days=2), load)
    assert warn["blockers"] == [] and any(word in w and "before the delivery" in w for w in warn["warnings"])


def test_new_load_and_truck_swap_are_checked_but_history_is_not(db):  # noqa: F811
    db.c.execute("update trucks set insurance_expires = %s where id = %s", (T - timedelta(days=30), db.t1))
    with pytest.raises(psycopg.errors.RaiseException), db.c.transaction():
        new_load(db, db.t1, db.anna, status="assigned")
    load = new_load(db, db.t2, db.bob, pu=T, status="in_transit")
    blocked(db, "insurance", "update loads set truck_id = %s, person_id = %s where id = %s", db.t1, db.anna, load)
    db.c.execute("update loads set dispatch_status = 'delivered' where id = %s", (load,))
    new_load(db, db.t1, db.anna, pu=T - timedelta(days=20), status="completed")
    new_load(db, db.t1, db.anna, pu=T - timedelta(days=20), status="assigned")                    # entering an old trip
    # a trip already running isn't stopped when a paper expires on the way
    run = new_load(db, db.t2, db.bob, pu=T, status="assigned")
    db.c.execute("update people set license_expires = %s where id = %s", (T - timedelta(days=1), db.bob))
    db.c.execute("update loads set dispatch_status = 'in_transit' where id = %s", (run,))


def test_owner_override_is_logged_and_narrow(db):  # noqa: F811
    db.c.execute("update trucks set registration_expires = %s where id = any(%s)", (T - timedelta(days=3), [db.t1, db.t2]))
    load, other = new_load(db), new_load(db)
    blocked(db, "reason", "select app.allow_assignment(%s, %s, %s, 'ok')", load, db.t1, db.anna)
    db.c.execute("select app.allow_assignment(%s, %s, %s, 'Renewed online, sticker in the mail')", (load, db.t1, db.anna))
    db.c.execute(ASSIGN, (db.t1, db.anna, load))
    assert "sticker in the mail" in db.v("select body from load_events where load_id = %s and kind = 'assign' order by id limit 1", load)
    blocked(db, "registration", ASSIGN, db.t2, db.bob, load)                                       # another truck
    blocked(db, "registration", ASSIGN, db.t1, db.anna, other)                                     # another load
    db.c.execute("update loads set dispatch_status = 'available' where id = %s", (load,))
    db.c.execute("update trucks set insurance_expires = %s where id = %s", (T - timedelta(days=1), db.t1))
    blocked(db, "insurance", ASSIGN, db.t1, db.anna, load)                                         # something new has expired since


def test_only_the_owner(db):  # noqa: F811
    db.c.execute("update trucks set registration_expires = %s where id = %s", (T - timedelta(days=3), db.t1))
    load = new_load(db)
    role = db.v("insert into roles (key, name, perms) values ('t40', 'T40', '{dispatch.view,dispatch.edit}') returning id")
    uid = db.v("insert into users (name, email, role_id) values ('T40', 't40@example.test', %s) returning id", role)
    db.c.execute("select set_config('app.user_id', %s, true)", (str(uid),))
    assert len(db.v("select app.assignment_check(%s, null, %s, %s)", db.t1, T, T)["blockers"]) == 1
    blocked(db, "Only the owner", "select app.allow_assignment(%s, %s, %s, 'please please')", load, db.t1, db.anna)
    blocked(db, "registration", ASSIGN, db.t1, db.anna, load)


def test_double_booking_is_a_warning(db):  # noqa: F811
    new_load(db, db.t1, db.anna, pu=T, days=3, status="assigned")
    see = lambda a, b: db.v("select app.assignment_check(%s, %s, %s, %s)", db.t1, db.anna, T + timedelta(days=a), T + timedelta(days=b))["warnings"]  # noqa: E731
    assert len(see(1, 2)) == 1 and "already on load" in see(1, 2)[0]
    assert see(3, 4) == []                                                                          # loads again the day it delivers


def test_suggestions_put_expired_trucks_with_the_blocked_ones(db):  # noqa: F811
    db.c.execute("update truck_assignments set start_date = %s where truck_id in (%s, %s)", (T - timedelta(days=100), db.t1, db.t2))
    db.c.execute("update trucks set insurance_expires = %s where id = %s", (T - timedelta(days=3), db.t1))
    db.c.execute("update trucks set insurance_expires = %s where id = %s", (T + timedelta(days=2), db.t2))
    load = new_load(db)
    got = {r["truck_id"]: r for r in db.q("select truck_id, blockers, warnings from app.suggest_trucks(%s)", load)}
    assert len(got[db.t1]["blockers"]) == 1 and "insurance expired" in got[db.t1]["blockers"][0] and got[db.t1]["warnings"] == []
    assert got[db.t2]["blockers"] == [] and len(got[db.t2]["warnings"]) == 1
    order = list(got)
    assert order.index(db.t2) < order.index(db.t1)


def test_suggestions_name_the_owner_operator_as_driver(db):  # noqa: F811
    db.c.execute("update truck_assignments set start_date = %s where truck_id = %s", (T - timedelta(days=100), db.t1))
    load = new_load(db)
    for role in ("owner", "driver"):
        db.c.execute("update people set role = %s where id in (select person_id from truck_assignments where truck_id = %s)", (role, db.t1))
        row = db.q("select drivers, person_id from app.suggest_trucks(%s) where truck_id = %s", load, db.t1)[0]
        assert row["drivers"] and row["person_id"], role
