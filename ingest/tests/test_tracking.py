"""Migration 0028: broker tracking links and "truck hasn't moved". Rolled back; see test_db_0024 for setup."""
import json
from datetime import datetime, timedelta, timezone

import psycopg
import pytest

from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

NOW = datetime.now(timezone.utc)


@pytest.fixture
def load(db):  # noqa: F811
    lid = db.v("""insert into loads (source, status, load_number, entity_id, truck_id, person_id, pu_date, del_date, revenue_cents, loaded_miles, dispatch_status, instructions)
                  values ('dispatch', 'completed', 'TRK-1', %s, %s, %s, current_date, current_date + 1, 987654, 100, 'in_transit', 'SECRET NOTE') returning id""", db.ent, db.t1, db.anna)
    db.c.execute("""insert into load_stops (load_id, seq, kind, facility, address, city, state, lat, lon, notes) values
                    (%s, 1, 'pickup', 'A', '1 Hidden St', 'Joliet', 'IL', 41.5, -88.1, 'SECRET NOTE'), (%s, 2, 'delivery', 'B', '2 Hidden St', 'Dallas', 'TX', 32.8, -96.8, null)""", (lid, lid))
    return lid


def ping(db, minutes_ago, lat, lon):  # noqa: F811
    db.c.execute("reset role")
    db.c.execute("insert into gps_positions (org_id, device_id, truck_id, ts, lat, lon, source) values ((select org_id from trucks where id = %s), 'T28', %s, %s, %s, %s, 'other')",
                 (db.t1, db.t1, NOW - timedelta(minutes=minutes_ago), lat, lon))
    db.c.execute("set local role abn_app")


def track(db, token):  # noqa: F811
    """As a stranger with only the link: no signed-in user."""
    db.c.execute("select set_config('app.user_id', '', true)")
    r = db.v("select app.broker_track(%s)", token)
    assert db.v("select count(*) from loads") == 0                      # the same connection sees nothing else
    db.c.execute("select set_config('app.user_id', %s, true)", (str(db.owner),))
    return r


def test_link_shows_the_trip_and_nothing_private(db, load):  # noqa: F811
    token = db.v("select app.create_tracking_link(%s)", load)
    assert db.v("select app.create_tracking_link(%s)", load) == token    # asking again gives the same link
    ping(db, 5, 37.123456, -92.654321)
    r = track(db, token)
    assert (r["load_number"], r["status"], len(r["stops"])) == ("TRK-1", "in_transit", 2)
    assert (r["position"]["lat"], r["position"]["lon"]) == (37.12, -92.65)
    text = json.dumps(r)
    for private in ("SECRET", "Hidden", "987654", "9876", "Anna", "T24-1"):
        assert private not in text
    assert track(db, "x" * 64) is None and track(db, "") is None and track(db, None) is None


def test_link_stops_showing_the_truck_after_delivery_and_can_be_turned_off(db, load):  # noqa: F811
    token = db.v("select app.create_tracking_link(%s)", load)
    ping(db, 5, 37.1, -92.6)
    db.c.execute("update loads set dispatch_status = 'delivered' where id = %s", (load,))
    assert track(db, token)["position"] is None
    db.c.execute("update load_tracking_links set revoked_at = now() where load_id = %s", (load,))
    assert track(db, token) is None
    assert db.v("select app.create_tracking_link(%s)", load) != token


def test_links_are_made_only_by_dispatch(db, load):  # noqa: F811
    db.c.execute("select set_config('app.user_id', '', true)")
    with pytest.raises(psycopg.errors.RaiseException):
        db.v("select app.create_tracking_link(%s)", load)


def standstill(db):  # noqa: F811
    db.c.execute("reset role")
    db.c.execute("select app.run_not_moving()")
    return db.q("select title, severity from notifications where kind = 'not_moving' and title like 'Truck T24-1 %%' and user_id = %s", db.owner)


def test_standing_still_is_reported_once(db, load):  # noqa: F811
    ping(db, 90, 37.5, -92.0)
    for m in (60, 30, 1):
        ping(db, m, 37.0, -92.0)
    assert len(standstill(db)) == 1 and len(standstill(db)) == 1
    assert standstill(db)[0]["severity"] == "info"


def test_driving_or_waiting_at_a_stop_is_not(db, load):  # noqa: F811
    ping(db, 60, 37.5, -92.0)
    ping(db, 20, 37.2, -92.0)
    ping(db, 1, 37.0, -92.0)
    assert standstill(db) == []
    db.c.execute("delete from gps_positions where device_id = 'T28'")
    for m in (90, 60, 1):
        ping(db, m, 41.5, -88.1)
    assert standstill(db) == []
