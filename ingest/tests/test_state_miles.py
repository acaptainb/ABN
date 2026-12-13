"""Miles by state from GPS. Places are real cities; the trips are made up."""
import json
import random
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from ingest import state_miles as sm
from ingest.tests.test_db_0024 import URL, db  # noqa: F401

needs_db = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")
CT = ZoneInfo("America/Chicago")                     # "Chicago" below is Joliet: a straight line from downtown would cross the lake
DAY = date(2031, 3, 10)
T0 = datetime(2031, 3, 10, 8, tzinfo=CT)
CHICAGO, INDY, LOUISVILLE = (41.52, -88.08), (39.77, -86.16), (38.25, -85.76)


def drive(stops, start=T0, mph=60, every=2, odo=None, factor=1.0):
    """Positions every few minutes along straight lines."""
    out, t = [], start
    for a, b in zip(stops, stops[1:]):
        steps = max(int(sm.miles(a, b) / mph * 60 / every), 1)
        for k in range(steps):
            out.append((t, a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps))
            t += timedelta(minutes=every)
    out.append((t, *stops[-1]))
    pts, total = [], 0.0
    for i, (ts, lat, lon) in enumerate(out):
        total += sm.miles(out[i - 1][1:], (lat, lon)) if i else 0
        pts.append(dict(ts=ts, lat=lat, lon=lon, odometer=None if odo is None else odo + total * factor))
    return pts


def total(days):
    return sum(m for d in days.values() for m, _ in d.values())


@pytest.mark.parametrize("place,state", [
    (CHICAGO, "IL"), (INDY, "IN"), ((32.78, -96.80), "TX"), ((38.90, -77.03), "DC"), ((35.15, -90.05), "TN"), ((35.146, -90.10), "AR"), ((41.26, -95.93), "NE"), ((41.26, -95.85), "IA"),
    ((39.11, -94.63), "KS"), ((39.10, -94.58), "MO"), ((47.61, -122.33), "WA"), ((27.95, -82.46), "FL"), ((19.43, -99.13), "ZZ"), ((43.65, -79.38), "ZZ")])
def test_places(place, state):
    assert sm.states_of([place]) == [state]


def test_states_fit_together():
    """Anywhere inside the country belongs to exactly one state: no gaps and no overlaps after simplifying."""
    import shapely
    _, shapes, tree = sm.borders()
    whole = shapely.union_all(shapes).buffer(-0.03)
    r = random.Random(1)
    pts = [p for p in (shapely.Point(r.uniform(-124, -67), r.uniform(25, 49)) for _ in range(20000)) if whole.contains(p)]
    at, _ = tree.query(pts, predicate="intersects")
    assert len(pts) > 8000 and len(at) == len(set(at)) == len(pts)


def test_trip_is_cut_at_the_borders():
    got = sm.day_miles(drive([CHICAGO, INDY, LOUISVILLE]), CT, DAY, DAY)[DAY]
    assert set(got) == {"IL", "IN", "KY"}
    assert total({DAY: got}) == pytest.approx(sm.miles(CHICAGO, INDY) + sm.miles(INDY, LOUISVILLE), rel=0.002)
    # the same trip with one position an hour gives the same division: the line is cut exactly where it crosses
    got = sm.day_miles(drive([CHICAGO, INDY]), CT, DAY, DAY)[DAY]
    rough = sm.day_miles(drive([CHICAGO, INDY], every=60), CT, DAY, DAY)[DAY]
    assert all(rough[s][0] == pytest.approx(got[s][0], abs=1.5) for s in got)
    assert all(g == 0 for _, g in got.values()) and sum(g for _, g in rough.values()) == pytest.approx(total({DAY: rough}))


def test_odometer_sets_the_total():
    got = sm.day_miles(drive([CHICAGO, INDY], odo=500_000, factor=1.1), CT, DAY, DAY)
    assert total(got) == pytest.approx(sm.miles(CHICAGO, INDY) * 1.1, rel=0.005)
    broken = sm.day_miles(drive([CHICAGO, INDY], odo=500_000, factor=9), CT, DAY, DAY)
    assert total(broken) == pytest.approx(sm.miles(CHICAGO, INDY), rel=0.005)


def test_parked_truck_drives_nothing():
    r = random.Random(2)
    pts = [dict(ts=T0 + timedelta(minutes=i), lat=41.9 + r.gauss(0, 0.0002), lon=-87.7 + r.gauss(0, 0.0002), odometer=None) for i in range(900)]
    assert total(sm.day_miles(pts, CT, DAY, DAY + timedelta(days=1))) < 0.5


def test_wrong_positions_are_ignored():
    """A position 500 miles off after a night parked, and one in the middle of a trip."""
    parked = [dict(ts=T0 - timedelta(hours=10) + timedelta(minutes=5 * i), lat=CHICAGO[0], lon=CHICAGO[1], odometer=None) for i in range(119)]
    trip = drive([CHICAGO, INDY])
    clean = total(sm.day_miles(parked + trip, CT, DAY - timedelta(days=1), DAY))
    trip[0] = {**trip[0], "lat": 33.0, "lon": -97.0}
    trip[40] = {**trip[40], "lat": 33.0, "lon": -97.0}
    assert total(sm.day_miles(parked + trip, CT, DAY - timedelta(days=1), DAY)) == pytest.approx(clean, abs=3)


def test_two_days_and_a_new_start_after_a_long_silence():
    night = drive([CHICAGO, INDY, LOUISVILLE], start=datetime(2031, 3, 10, 22, tzinfo=CT))
    got = sm.day_miles(night, CT, DAY, DAY + timedelta(days=1))
    assert set(got) == {DAY, DAY + timedelta(days=1)} and total({1: got[DAY]}) == pytest.approx(120, abs=3)
    jump = [dict(ts=T0, lat=CHICAGO[0], lon=CHICAGO[1], odometer=None), dict(ts=T0 + timedelta(days=3), lat=INDY[0], lon=INDY[1], odometer=None)]
    assert total(sm.day_miles(jump, CT, DAY, DAY + timedelta(days=3))) == 0


def test_stretches():
    d = [DAY + timedelta(days=n) for n in (0, 1, 2, 5)]
    assert sm._stretches(d) == [(d[0], d[2]), (d[3], d[3])]
    assert len(sm._stretches([DAY + timedelta(days=n) for n in range(70)])) == 3


@needs_db
def test_fills_only_days_without_an_eld_report(db, monkeypatch):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)
    db.c.execute("reset role")
    for day in (0, 1):
        for p in drive([INDY, CHICAGO] if day else [CHICAGO, INDY], start=T0 + timedelta(days=day)):
            db.c.execute("insert into gps_positions (org_id, device_id, truck_id, ts, lat, lon, source) values ((select org_id from trucks where id = %s), 'T39', %s, %s, %s, %s, 'other')",
                         (db.t1, db.t1, p["ts"], p["lat"], p["lon"]))
    db.c.execute("set local role abn_app")
    db.c.execute("select set_config('app.worker', '1', true)")
    assert sm.run(db.c)["truck_days"] >= 2
    assert sm.run(db.c) == {}                                          # nothing new: nothing to do
    ifta = lambda: {r["state"]: (float(r["miles"]), float(r["gps_miles"])) for r in db.q("select state, miles, gps_miles from ifta_by_truck where truck_id = %s", db.t1)}  # noqa: E731
    one = sm.miles(CHICAGO, INDY)
    got = ifta()
    assert set(got) == {"IL", "IN"} and sum(m for m, _ in got.values()) == pytest.approx(2 * one, rel=0.01)
    db.c.execute("insert into eld_miles (truck_id, period_start, period_end, state, miles) values (%s, %s, %s, 'IN', 200)", (db.t1, DAY, DAY))
    got = ifta()
    assert sum(g for _, g in got.values()) == pytest.approx(one, rel=0.01) and sum(m for m, _ in got.values()) == pytest.approx(one + 200, rel=0.01)


@needs_db
def test_only_the_worker_saves(db):  # noqa: F811
    import psycopg
    with pytest.raises(psycopg.errors.RaiseException), db.c.transaction():
        db.c.execute("select app.save_gps_miles(%s, %s, %s)", (db.t1, DAY, json.dumps([])))
    with pytest.raises(psycopg.errors.InsufficientPrivilege), db.c.transaction():
        db.c.execute("insert into gps_state_miles (org_id, truck_id, day, state, miles) values (1, %s, %s, 'IL', 5)", (db.t1, DAY))
