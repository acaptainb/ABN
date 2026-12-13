"""GPS arrivals and departures together with the driver's own taps (migration 0026). Rolled back; see test_db_0024 for setup."""
from datetime import datetime, timedelta, timezone

import pytest

from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

LAT, LON = 35.2, -80.8                # the stop; one hundredth of a degree north is 0.7 miles
NOW = datetime.now(timezone.utc)


@pytest.fixture
def stop(db):  # noqa: F811
    load = db.v("""insert into loads (source, status, load_number, entity_id, truck_id, person_id, pu_date, del_date, revenue_cents, loaded_miles, dispatch_status)
                   values ('dispatch', 'completed', 'GPS-1', %s, %s, %s, current_date, current_date, 100000, 100, 'at_delivery') returning id""", db.ent, db.t1, db.anna)
    sid = db.v("""insert into load_stops (load_id, seq, kind, city, state, lat, lon, appt_start, arrived_at, arrival_source)
                  values (%s, 1, 'delivery', 'Charlotte', 'NC', %s, %s, now(), %s, 'driver') returning id""", load, LAT, LON, NOW - timedelta(minutes=10))
    db.c.execute("reset role")        # the worker's job writes positions

    class S:
        def ping(self, minutes_ago, miles):
            db.c.execute("insert into gps_positions (org_id, device_id, truck_id, ts, lat, lon, source) values ((select org_id from trucks where id = %s), 'T26', %s, %s, %s, %s, 'other')",
                         (db.t1, db.t1, NOW - timedelta(minutes=minutes_ago), LAT + miles / 69.0, LON))

        def run(self):
            db.c.execute("select app.run_ontime()")
            return db.q("select s.arrived_at, s.departed_at, l.dispatch_status from load_stops s join loads l on l.id = s.load_id where s.id = %s", sid)[0]
    return S()


def test_old_position_does_not_undo_a_tapped_arrival(stop):
    stop.ping(55, 40)                 # the last GPS position is from before the tap, 40 miles away
    r = stop.run()
    assert r["departed_at"] is None and r["dispatch_status"] == "at_delivery"


def test_wrong_pin_never_marks_the_truck_gone(stop):
    stop.ping(5, 3)                   # parked at the real dock, 3 miles from the pin
    stop.ping(1, 3)
    assert stop.run()["departed_at"] is None


def test_real_departure_is_still_found(stop):
    stop.ping(9, 0)
    stop.ping(4, 0.1)
    stop.ping(1, 5)
    r = stop.run()
    assert r["departed_at"] == NOW - timedelta(minutes=4) and r["dispatch_status"] == "delivered"


def test_departure_is_never_before_arrival(stop):
    stop.ping(15, 0)                  # seen at the dock just before the tap, then already on the road
    stop.ping(1, 5)
    r = stop.run()
    assert r["departed_at"] == r["arrived_at"]
