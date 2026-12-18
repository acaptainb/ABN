"""Samsara worker against the fake server. Rolled back; see test_db_0024."""
import time
import urllib.parse
import urllib.request
from datetime import datetime, time as midnight, timedelta, timezone

import pytest

from ingest import samsara
from ingest.common import CENTRAL
from ingest.samsara_fake import FLEET, serve
from ingest.tests.test_db_0024 import URL, db  # noqa: F401

pytestmark = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")

TOKEN = "samsara_api_test_not_a_real_token"
SP = "samsara_test"


@pytest.fixture
def box(db, monkeypatch):
    db.c.execute("select set_config('app.worker', '1', true)")
    httpd = serve()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    monkeypatch.setenv("ABN_SAMSARA_URL", base)

    def save(conn):
        conn.execute(f"release savepoint {SP}")
        conn.execute(f"savepoint {SP}")

    def undo(conn):
        conn.execute(f"rollback to savepoint {SP}")
        conn.execute(f"savepoint {SP}")

    monkeypatch.setattr(samsara, "save", save)
    monkeypatch.setattr(samsara, "undo", undo)

    class Box:
        def arm(self):
            db.c.execute(f"savepoint {SP}")

        def run(self):
            self.arm()
            return samsara.run(db.c)

        def switch(self, **qs):
            urllib.request.urlopen(base + "/__switch?" + urllib.parse.urlencode(qs), timeout=5).read()

        def hits(self, path=None):
            return [h for h in httpd.state.hits if path is None or h[1] == path]

    try:
        yield Box()
    finally:
        httpd.shutdown()
        httpd.server_close()


def account(db):
    return db.v("insert into samsara_accounts (label, api_token) values ('SG', %s) returning id", TOKEN)


def vin(db, truck, fleet):
    db.c.execute("update trucks set vin = %s where id = %s", (fleet["vin"], truck))


def feed(db, name):
    return db.q("select status, last_error, cursor from samsara_feeds where feed = %s", name)[0]


def due(db, *names):
    db.c.execute("update samsara_feeds set last_run_at = now() - interval '2 days' where feed = any(%s)", (list(names),))


def test_no_account_does_almost_nothing(box, db):
    t0 = time.perf_counter()
    assert box.run() == {"accounts": 0}
    assert time.perf_counter() - t0 < 0.5 and box.hits() == []


def test_paging_matching_gps_faults_and_maintenance(box, db):
    vin(db, db.t1, FLEET[0])
    vin(db, db.t2, FLEET[1])
    unit = db.truck("SG-UNIT")
    plate = db.truck("SG-PLATE")
    db.c.execute("update trucks set unit_no = %s where id = %s", (FLEET[2]["name"], unit))
    db.c.execute("update trucks set plate = %s, vin = 'DIFFERENTVIN00001' where id = %s", (FLEET[3]["licensePlate"], plate))
    taken = db.truck("105")
    db.c.execute("update trucks set vin = %s where id = %s", (FLEET[4]["vin"], taken))
    account(db)
    db.c.execute("insert into samsara_vehicles (account_id, samsara_id, name, truck_id, match, match_reason) values ((select id from samsara_accounts), 'already', 'x', %s, 'confirmed', 'chosen by hand')", (taken,))
    db.c.execute("insert into samsara_vehicles (account_id, samsara_id, name, match, match_reason) values ((select id from samsara_accounts), %s, 'leave me', 'ignored', 'chosen by hand')", (FLEET[5]["id"],))
    db.c.execute("insert into samsara_drivers (account_id, samsara_id, name, person_id, match, match_reason) values ((select id from samsara_accounts), 'sd01', 'T24 Bob', %s, 'suggested', 'chosen by hand')", (db.bob,))
    box.run()
    assert len(box.hits("/fleet/vehicles")) >= 3
    assert all(m == "GET" for m, _ in box.hits())
    rows = {r["samsara_id"]: r for r in db.q("select samsara_id, match, match_reason, truck_id from samsara_vehicles")}
    assert rows[FLEET[0]["id"]]["match"] == "confirmed" and rows[FLEET[0]["id"]]["match_reason"] == "VIN" and rows[FLEET[0]["id"]]["truck_id"] == db.t1
    assert rows[FLEET[1]["id"]]["match"] == "confirmed" and rows[FLEET[1]["id"]]["truck_id"] == db.t2
    assert rows[FLEET[2]["id"]]["match"] == "suggested" and rows[FLEET[2]["id"]]["match_reason"] == "unit number"
    assert rows[FLEET[3]["id"]]["match"] == "suggested" and rows[FLEET[3]["id"]]["match_reason"] == "plate"
    assert rows[FLEET[4]["id"]]["match"] != "confirmed"
    assert rows[FLEET[5]["id"]]["match"] == "ignored" and rows[FLEET[5]["id"]]["truck_id"] is None
    driver = db.q("select * from samsara_drivers where samsara_id = 'sd01'")[0]
    assert driver["person_id"] == db.bob and driver["match"] == "suggested"
    assert "555-0100" not in str(db.q("select * from samsara_drivers")) and "anna.login" not in str(db.q("select * from samsara_drivers"))
    points = db.q("select ts, speed_mph, odometer from gps_positions where device_id = %s order by ts", "samsara:" + FLEET[0]["id"])
    assert len(points) == 2 and points[-1]["speed_mph"] == 0 and points[0]["speed_mph"] >= 5
    metres = int(800_000 * 1609.344 + 1 * 1000 + 6 * 160.9344)
    assert float(points[-1]["odometer"]) == samsara.metres_to_miles(metres)
    fault = db.q("select code, severity, lamps, cleared_at from truck_faults where truck_id = %s", db.t1)[0]
    assert fault["code"] == "SPN 3226 FMI 5" and fault["severity"] == "stop" and "stop" in fault["lamps"] and fault["cleared_at"] is None
    warn = db.q("select code, severity, lamps from truck_faults where truck_id = %s", db.t2)[0]
    assert warn["code"] == "P0100" and warn["severity"] == "warning"
    insp = db.q("select kind, result, driver_name, person_id, odometer from truck_inspections")[0]
    assert insp["kind"] == "pre_trip" and insp["result"] == "unsafe" and insp["driver_name"] == "T24 Anna" and insp["person_id"] is None
    assert db.q("select kind, comment from inspection_defects")[0]["kind"] == "Brakes"
    schedules = {r["status"]: r for r in db.q("select title, status, notes, due_miles from external_maintenance where what = 'schedule'")}
    assert schedules["overdue"]["title"] == "Oil and filters" and "overdue" in schedules["overdue"]["notes"]
    assert schedules["upcoming"]["notes"] == "due in 3 days"
    order = db.q("select title, cost_cents, shop, status from external_maintenance where what = 'work_order'")[0]
    assert order == {"title": "Replace brake shoes", "cost_cents": 15025, "shop": "Yard shop", "status": "Open"}
    assert db.q("select * from driver_clocks") == []


def test_rerun_does_not_duplicate_and_a_cleared_fault_closes(box, db):
    vin(db, db.t1, FLEET[0])
    vin(db, db.t2, FLEET[1])
    account(db)
    box.run()
    due(db, "faults", "vehicles", "gps")
    box.run()
    assert db.v("select count(*) from samsara_vehicles") == 12
    assert db.v("select count(*) from truck_faults where truck_id = %s and cleared_at is null", db.t1) == 0
    assert db.v("select count(*) from truck_faults where truck_id = %s and cleared_at is null", db.t2) == 1
    assert db.v("""select count(*) from gps_positions g where device_id like 'samsara:%%'
                    and exists (select 1 from gps_positions g2 where g2.device_id = g.device_id and g2.ts = g.ts and g2.id <> g.id)""") == 0


def test_crash_before_commit_then_a_full_run_inserts_once(box, db, monkeypatch):
    account(db)

    def save(conn):
        conn.execute(f"rollback to savepoint {SP}")
        conn.execute(f"savepoint {SP}")
        raise RuntimeError("crash")

    monkeypatch.setattr(samsara, "save", save)
    with pytest.raises(RuntimeError):
        box.run()
    assert db.v("select count(*) from samsara_vehicles") == 0
    monkeypatch.setattr(samsara, "save", lambda conn: (conn.execute(f"release savepoint {SP}"), conn.execute(f"savepoint {SP}")))
    box.run()
    assert db.v("select count(*) from samsara_vehicles") == 12


def test_crash_after_one_page_restarts_without_duplicates(box, db, monkeypatch):
    account(db)
    n = {"i": 0}

    def save(conn):
        n["i"] += 1
        conn.execute(f"release savepoint {SP}")
        conn.execute(f"savepoint {SP}")
        if n["i"] == 1:
            raise RuntimeError("crash")

    monkeypatch.setattr(samsara, "save", save)
    with pytest.raises(RuntimeError):
        box.run()
    assert db.v("select count(*) from samsara_vehicles") == 4
    monkeypatch.setattr(samsara, "save", lambda conn: (conn.execute(f"release savepoint {SP}"), conn.execute(f"savepoint {SP}")))
    due(db, "vehicles")
    box.run()
    assert db.v("select count(*) from samsara_vehicles") == 12


def test_expired_cursor_restarts_the_feed(box, db):
    vin(db, db.t1, FLEET[0])
    account(db)
    box.run()
    before = db.v("select count(*) from gps_positions where device_id like 'samsara:%%'")
    box.switch(cursor="expired")
    due(db, "gps")
    box.run()
    assert feed(db, "gps")["status"] == "ok"
    assert db.v("""select count(*) from gps_positions g where device_id like 'samsara:%%'
                    and exists (select 1 from gps_positions g2 where g2.device_id = g.device_id and g2.ts = g.ts and g2.id <> g.id)""") == 0
    assert db.v("select count(*) from gps_positions where device_id like 'samsara:%%'") >= before


def test_bad_token_stops_the_account(box, db):
    account(db)
    box.switch(token="bad")
    box.run()
    assert db.v("select status from samsara_accounts") == "refused"
    assert TOKEN not in str(db.q("select status, last_error from samsara_accounts"))
    seen = len(box.hits())
    box.run()
    assert len(box.hits()) == seen


def test_one_refused_feed_does_not_stop_the_others(box, db):
    vin(db, db.t1, FLEET[0])
    account(db)
    box.switch(feed="/fleet/hos/clocks", code="403")
    box.run()
    assert feed(db, "hos")["status"] == "no_access" and feed(db, "hos")["last_error"] == samsara.NO_ACCESS
    assert feed(db, "gps")["status"] == "ok"
    hos = len(box.hits("/fleet/hos/clocks"))
    due(db, "gps")
    box.run()
    assert len(box.hits("/fleet/hos/clocks")) == hos
    db.c.execute("update samsara_feeds set last_run_at = now() - interval '2 days' where feed = 'hos'")
    box.run()
    assert len(box.hits("/fleet/hos/clocks")) > hos


def test_retry_after_is_honoured_and_a_long_wait_is_not(box, db):
    account(db)
    box.switch(code="429", times="1", retry="1")
    t0 = time.perf_counter()
    box.run()
    assert 0.8 <= time.perf_counter() - t0 < 8
    assert feed(db, "vehicles")["status"] == "ok"
    box.switch(clear="1", code="429", times="1", retry="60")
    due(db, "vehicles")
    t0 = time.perf_counter()
    box.run()
    assert time.perf_counter() - t0 < 5
    assert "wait" in feed(db, "vehicles")["last_error"]


def test_a_slow_server_does_not_hold_the_round(box, db):
    account(db)
    box.switch(slow="30")
    t0 = time.perf_counter()
    box.run()
    assert time.perf_counter() - t0 < 10
    assert feed(db, "vehicles")["status"] == "error"
    assert TOKEN not in feed(db, "vehicles")["last_error"]


def test_the_token_never_lands_in_an_error_or_the_database(box, db, monkeypatch):
    account(db)
    box.switch(code="500", times="8", echo="1")
    box.run()
    blob = str(db.q("select status, last_error from samsara_feeds")) + str(db.q("select status, last_error from samsara_accounts"))
    assert TOKEN not in blob and "Bearer" not in blob
    db.c.execute("reset role")
    assert TOKEN not in str(db.q("select before::text, after::text from audit_log where table_name like 'samsara%%'"))

    def boom(conn, account_id, token, base):
        samsara._secret = token
        raise RuntimeError(f"blew up {token}")

    monkeypatch.setattr(samsara, "_sync_account", boom)
    db.c.execute("set local role abn_app")
    db.c.execute("select set_config('app.worker', '1', true)")
    with pytest.raises(RuntimeError) as caught:
        box.run()
    assert TOKEN not in str(caught.value)


def test_confirmed_driver_gets_a_clock(box, db):
    account(db)
    box.run()
    db.c.execute("""update samsara_drivers set person_id = %s, match = 'confirmed', match_reason = 'chosen by hand'
                     where samsara_id = 'sd01'""", (db.anna,))
    due(db, "hos")
    box.run()
    clock = db.q("select duty_status, drive_left_min, shift_left_min from driver_clocks")[0]
    assert clock == {"duty_status": "driving", "drive_left_min": 60, "shift_left_min": 120}


def test_history_keeps_the_live_last_point_and_does_not_alert(box, db):
    vin(db, db.t1, FLEET[0])
    account(db)
    box.run()
    now = datetime.now(timezone.utc)
    live = db.v("""insert into gps_positions (org_id, truck_id, device_id, ts, lat, lon, speed_mph, source)
                   values (app.org_id(), %s, 'live', %s, 35.2, -80.8, 0, 'other') returning id""", db.t1, now)
    load = db.v("""insert into loads (source, status, load_number, entity_id, truck_id, person_id, pu_date, del_date, revenue_cents, dispatch_status)
                   values ('dispatch','completed','SG-H', %s, %s, %s, current_date, current_date, 100, 'in_transit') returning id""", db.ent, db.t1, db.anna)
    db.c.execute("""insert into load_stops (load_id, seq, kind, city, state, lat, lon) values (%s, 1, 'delivery', 'Charlotte', 'NC', 35.2, -80.8)""", (load,))
    db.c.execute("select app.run_ontime()")
    events = db.v("select count(*) from load_events")
    stop = db.q("select arrived_at, departed_at from load_stops")[0]
    day = (now - timedelta(days=5)).date()
    first = samsara.history(db.c, day, day, None)
    assert first["inserted"] > 0
    begin = datetime.combine(day, midnight.min, CENTRAL)
    end = begin + timedelta(minutes=5)
    assert db.v("select count(*) from gps_positions where truck_id = %s and ts = %s", db.t1, end) == 1
    assert db.v("select count(*) from gps_positions where truck_id = %s and ts = %s", db.t1, end - timedelta(seconds=5)) == 0
    assert db.v("select id from gps_positions where truck_id = %s order by ts desc limit 1", db.t1) == live
    db.c.execute("select app.run_ontime()")
    assert db.q("select arrived_at, departed_at from load_stops")[0] == stop
    assert db.v("select count(*) from load_events") == events
    again = samsara.history(db.c, day, day, None)
    assert again.get("done") is True and again["inserted"] == 0
