"""Scheduled reports: when they are due (pure) and what they say (database, rolled back; see test_db_0024 for setup)."""
import json
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import psycopg
import pytest

from ingest import reports
from ingest.tests.test_db_0024 import URL, db  # noqa: F401

CT = ZoneInfo("America/Chicago")
needs_db = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")


def test_periods():
    p = reports.periods(datetime(2026, 12, 16, 7, 0, tzinfo=CT))          # a Wednesday
    assert p == {"ops_daily": (date(2026, 12, 16), date(2026, 12, 16)), "week_money": (date(2026, 12, 7), date(2026, 12, 13)),
                 "month_close": (date(2026, 11, 1), date(2026, 11, 30)), "ifta": (date(2026, 7, 1), date(2026, 9, 30))}
    assert reports.periods(datetime(2026, 12, 16, 6, 59, tzinfo=CT)) == {}
    p = reports.periods(datetime(2027, 1, 1, 9, 0, tzinfo=CT))            # over new year
    assert p["month_close"] == (date(2026, 12, 1), date(2026, 12, 31)) and p["ifta"] == (date(2026, 10, 1), date(2026, 12, 31))
    assert p["week_money"] == (date(2026, 12, 21), date(2026, 12, 27))


def test_ifta_due_moves_off_weekends():
    assert reports.ifta_due(date(2026, 12, 31)) == date(2027, 2, 1)       # Jan 31 2027 is a Sunday
    assert reports.ifta_due(date(2026, 9, 30)) == date(2026, 11, 2)       # Oct 31 2026 is a Saturday
    assert reports.ifta_due(date(2027, 3, 31)) == date(2027, 4, 30)


def test_numbers():
    assert [reports.money(c) for c in (None, 12345678, -150_50, 49)] == ["$0", "$123,457", "-$151", "$0"]
    assert reports.change(150, 100) == "+50%" and reports.change(50, -100) == "+150%" and reports.change(5, 0) == "—"


def test_pdf_opens_and_escapes():
    from pypdf import PdfReader
    import io
    body = {"sections": [reports.section("Loads", [["A<b>&", "Chicago → Dallas"]], ["Load", "Lane"]), reports.section("Empty", [])]}
    text = PdfReader(io.BytesIO(reports.pdf({"title": "T", "summary": "s", "content": body}))).pages[0].extract_text()
    assert "A<b>&" in text and "Chicago to Dallas" in text and "None." in text


def as_worker(db):  # noqa: F811
    db.c.execute("select set_config('app.worker', '1', true)")


def cells(made, title):
    return next(s for s in made[2] if s["title"] == title)["rows"]


@needs_db
def test_week_adds_up(db):  # noqa: F811
    """The whole company is in the report, so compare with and without the new load: exact differences."""
    a, b = date(2031, 3, 10), date(2031, 3, 16)
    assert reports.week_money(db.c, a, b) is None or cells(reports.week_money(db.c, a, b), "The week")[0][1] == "0"
    lid = db.load(db.t1, db.anna, 200_000, loaded_miles=500)               # 30 % driver
    db.c.execute("insert into load_expenses (load_id, kind, amount_cents, paid_by) values (%s, 'lumper', 10000, 'company')", (lid,))
    db.c.execute("insert into fuel_tx (provider, card_last4, ts, product, gallons, unit_price_cents, amount_cents, truck_id, state) values ('tcs', '2424', '2031-03-12 12:00-05', 'diesel', 100, 400, 40000, %s, 'IL')", (db.t1,))
    db.load(db.t1, db.anna, 100_000, pu=date(2031, 3, 9), de=date(2031, 3, 9))         # the Sunday before: not this week
    made = reports.week_money(db.c, a, b)
    rows = {r[0]: r for r in cells(made, "The week")}
    assert rows["Revenue"][1:] == ["$2,000", "$1,000", "+100%"] and rows["Driver and owner pay"][1] == "$600"
    assert rows["Revenue per loaded mile"][1] == "$4.00"
    assert rows["Left after these"][1] == "$900"                           # 2000 - 600 - 100 - 400
    assert cells(made, "Trucks, best to worst") == [["T24-1", "1", "$2,000", "$400", "$900"]]
    db.c.execute("update trucks set ownership = 'owner_op' where id = %s", (db.t1,))             # their fuel is taken out of their settlement: not our cost
    made = reports.week_money(db.c, a, b)
    rows = {r[0]: r for r in cells(made, "The week")}
    assert (rows["Fuel"][1], rows["Fuel advanced to owner-operators"][1]) == ("$0", "$400")
    assert cells(made, "Trucks, best to worst")[0][0] == "T24-1 (owner-op)" and cells(made, "Trucks, best to worst")[0][4] == rows["Left after these"][1]


@needs_db
def test_owner_operator_fuel_is_not_a_load_cost(db):  # noqa: F811
    lid = db.load(db.t1, db.anna, 200_000, loaded_miles=500)
    db.c.execute("insert into fuel_tx (provider, card_last4, ts, product, gallons, unit_price_cents, amount_cents, truck_id, state) values ('tcs', '2424', '2031-03-12 12:00-05', 'diesel', 100, 400, 40000, %s, 'IL')", (db.t1,))
    assert db.v("select fuel_share_cents from load_profit where load_id = %s", lid) == 40_000
    db.c.execute("update trucks set ownership = 'owner_op' where id = %s", (db.t1,))
    assert db.v("select fuel_share_cents from load_profit where load_id = %s", lid) == 0


@needs_db
def test_close_lists_what_is_open(db):  # noqa: F811
    a, b = date(2031, 3, 1), date(2031, 3, 31)
    assert reports.month_close(db.c, a, b) is None
    db.load(None, None, 100_000)
    db.bank(-5000)
    todo = dict(map(tuple, cells(reports.month_close(db.c, a, b), "Still to do")))
    assert todo["Bank lines without a category"] == "1" and todo["Loads without a truck"] == "1" and todo["Delivered loads not invoiced"] == "1"


@needs_db
def test_ifta_per_usdot_and_gaps(db):  # noqa: F811
    assert reports.ifta(db.c, date(2031, 1, 1), date(2031, 3, 31)) is None
    db.c.execute("insert into eld_miles (truck_id, period_start, period_end, state, miles) values (%s, '2031-03-01', '2031-03-31', 'IL', 650), (%s, '2031-03-01', '2031-03-31', 'IN', 100)", (db.t1, db.t2))
    db.c.execute("insert into fuel_tx (provider, card_last4, ts, product, gallons, unit_price_cents, amount_cents, truck_id, state) values ('tcs', '2424', '2031-03-12 12:00-05', 'diesel', 100, 400, 40000, %s, 'IL')", (db.t1,))
    made = reports.ifta(db.c, date(2031, 1, 1), date(2031, 3, 31))
    assert cells(made, "T24 (USDOT 24)") == [["IL", "650", "100.0"], ["IN", "100", "0.0"], ["Total", "750", "100.0"]]
    assert cells(made, "Trucks with only half the data") == [["T24-2", "miles but no fuel"]]


@needs_db
def test_daily_shows_todays_work_and_no_money(db):  # noqa: F811
    today = datetime.now(CT).date()
    lid = db.load(db.t1, db.anna, 987_654, pu=today, de=today, status="dispatched", load_number="DAY-1")
    db.c.execute("insert into load_stops (load_id, seq, kind, city, state, appt_start, risk) values (%s, 1, 'pickup', 'Joliet', 'IL', %s, 'late')",
                 (lid, datetime.combine(today, datetime.min.time(), CT) + timedelta(hours=13)))
    old = db.load(db.t2, db.bob, 500, status="delivered", load_number="DAY-2")
    db.c.execute("update loads set delivered_at = now() - interval '29 days 23 hours' where id = %s", (old,))       # the oldest is listed first
    made = reports.ops_daily(db.c, today, today)
    assert ["DAY-1", "T24-1", "T24 Anna", "pickup", "01:00 PM"] in [r[:5] for r in cells(made, "Appointments today")]
    assert "DAY-1" in [r[0] for r in cells(made, "Late or about to be")]
    assert "DAY-2" in [r[0] for r in cells(made, "Delivered, no POD yet")]
    free = [r[0] for r in cells(made, "Trucks without a load")]
    assert "T24-2" in free and "T24-1" not in free
    assert "9,876" not in json.dumps(made[2]) and "$" not in json.dumps(made[2])


@needs_db
def test_saved_once_and_only_for_the_right_people(db):  # noqa: F811
    args = ("select app.save_report('week_money', '2031-03-10', '2031-03-16', 'T', 'S', '{\"sections\":[]}')",)
    with pytest.raises(psycopg.errors.RaiseException), db.c.transaction():
        db.c.execute(*args)                                               # not the worker
    as_worker(db)
    rid = db.v(*args)
    assert rid and db.v(*args) is None                                    # the second time nothing happens
    daily = db.v("select app.save_report('ops_daily', '2031-03-16', '2031-03-16', 'D', 'S', '{}')")
    assert db.v("select link from notifications where kind = 'report' and dedupe_key = 'report:' || %s and user_id = %s", rid, db.owner) == f"/api/insights/report?id={rid}"
    role = db.v("insert into roles (key, name, perms) values ('t30', 'T30 dispatch', '{dispatch.view}') returning id")
    uid = db.v("insert into users (name, email, role_id) values ('T30', 't30@example.test', %s) returning id", role)
    db.c.execute("select set_config('app.user_id', %s, true)", (str(uid),))
    assert [r["id"] for r in db.q("select id from scheduled_reports where id = any(%s)", [rid, daily])] == [daily]
    with pytest.raises(psycopg.errors.InsufficientPrivilege), db.c.transaction():
        db.c.execute("delete from scheduled_reports")


def test_long_lists_are_cut_and_say_so():
    s = reports.section("X", [[i] for i in range(20)], links=["/x"] * 20, most=15)
    assert len(s["rows"]) == len(s["links"]) == 15 and s["note"] == "And 5 more."
