"""File layouts other than the plain one: what portals and spreadsheets really produce. All values are made up."""
from datetime import date, datetime, time, timezone
from decimal import Decimal

import pytest

from ingest.common import CENTRAL, RowError, last4, number, parse_dt, parse_time, read_table
from ingest.importers.eld import state_code, title_period
from ingest.tests.test_db_0024 import URL, db  # noqa: F401
from ingest.tests.test_imports_db import go  # noqa: F401

needs_db = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")


@pytest.mark.parametrize("v,want", [("N/A", None), ("", None), ("--", None), ("1,234.5", Decimal("1234.5")), ("(5)", Decimal(-5)), ("-5", Decimal(-5)), ("5-", Decimal(-5)), (7, Decimal(7))])
def test_number(v, want):
    assert number(v) == want


def test_number_rejects_words():
    with pytest.raises(RowError):
        number("see note")


@pytest.mark.parametrize("v,t,want", [
    ("12/01/2026", "8:15 PM", (20, 15)), ("12/01/2026 20:15", None, (20, 15)), ("2026-12-01 08:15 PM", None, (20, 15)), ("Dec 1, 2026 8:15PM CST", None, (20, 15)),
    ("12/1/26", "2015", (20, 15)), (datetime(2026, 12, 1), time(20, 15), (20, 15)), (datetime(2026, 12, 1), 20.25 / 24, (20, 15)), ("01-Dec-2026", "815", (8, 15)), ("2026-12-01T20:15:00", None, (20, 15)),
    ("12/01/2026 00:00", "20:15", (20, 15)), ("12/01/2026", "", (0, 0)), ("December 1, 2026", None, (0, 0))])
def test_dates_and_times(v, t, want):
    d = parse_dt(v, t)
    assert (d.date(), (d.hour, d.minute)) == (date(2026, 12, 1), want) and d.tzinfo is CENTRAL


def test_stated_offset_is_kept():
    assert parse_dt("2026-12-01T20:15:00Z") == datetime(2026, 12, 1, 20, 15, tzinfo=timezone.utc)


@pytest.mark.parametrize("bad", ["13/45/2026", "soon", "2026-13-01"])
def test_bad_dates(bad):
    with pytest.raises(RowError):
        parse_dt(bad)
    with pytest.raises(RowError):
        parse_time("25:99")


def test_card_zeros_lost_by_excel():
    assert last4(42) == "0042" and last4(1234) == "1234" and last4("****-1234") == "1234"


def test_states():
    assert [state_code(x) for x in ("IL", "il", "Illinois", "US-IL", "IL - Illinois", "Illinois (IL)", "New York", "IL Miles")] == ["IL"] * 6 + ["NY", "IL"]
    assert [state_code(x) for x in ("Total", "", None, "ILL", "XX", "Vehicle", "MPG", "IL - Indiana")] == [None] * 8


def test_title_period():
    assert title_period([["IFTA report"], ["Period:", "10/01/2026 - 12/31/2026"]]) == (date(2026, 10, 1), date(2026, 12, 31))
    assert title_period([["IFTA Q4 2026"]]) == (date(2026, 10, 1), date(2026, 12, 31)) == title_period([["2026 Q4"]])
    assert title_period([["Mileage, February 2028"]]) == (date(2028, 2, 1), date(2028, 2, 29))
    assert title_period([["From: Oct 1, 2026", "To: Oct 31, 2026"]]) == (date(2026, 10, 1), date(2026, 10, 31))
    assert title_period([["Report created 12/13/2026"]]) is None


def test_web_page_named_xls(tmp_path):
    p = tmp_path / "x.xls"
    p.write_text("<html><body><table><tr><th colspan=2>Title</th></tr><tr><td>A&amp;B</td><td> 5 </td></tr></table></body></html>")
    assert read_table(p) == [["Title", ""], ["A&B", "5"]]


@pytest.mark.parametrize("head,word", [(b"\xd0\xcf\x11\xe0\xa1\xb1", "Save As"), (b"%PDF-1.7", "PDF"), (b"PK\x03\x04broken", "Excel")])
def test_files_that_cannot_be_read_say_what_to_do(tmp_path, head, word):
    p = tmp_path / "x.xls"
    p.write_bytes(head + b" " * 50)
    with pytest.raises(RowError, match=word):
        read_table(p)


def test_excel_skips_a_cover_sheet_and_keeps_whole_numbers(tmp_path):
    from openpyxl import Workbook
    wb = Workbook()
    wb.active.append(["Cover page"])
    ws = wb.create_sheet("Data")
    ws.append(["Unit", "Time"])
    ws.append([101.0, time(8, 15)])
    wb.save(tmp_path / "x.xlsx")
    assert read_table(tmp_path / "x.xlsx") == [["Unit", "Time"], [101, time(8, 15)]]


def miles(db):  # noqa: F811
    return {(r["unit_no"], r["state"]): float(r["miles"]) for r in db.q("select t.unit_no, e.state, e.miles from eld_miles e join trucks t on t.id = e.truck_id where t.unit_no like 'T24-%%' and e.void_key = 0")}


@needs_db
def test_one_column_per_state(db, go):  # noqa: F811
    r = go("eld", "IFTA Mileage Report,,,,\nPeriod: 01/01/2031 - 03/31/2031,,,,\nVehicle,IL,Indiana,OH,Total Miles\nT24-1,\"1,200.5\",300,,1500.5\nT24-2,0,50,10,60\nTotal,1200.5,350,10,1560.5\n")
    assert (r.get("errors"), r["inserted"]) == (0, 4), r
    assert miles(db) == {("T24-1", "IL"): 1200.5, ("T24-1", "IN"): 300, ("T24-2", "IN"): 50, ("T24-2", "OH"): 10}
    assert r["period"] == ["2031-01-01", "2031-03-31"]


@needs_db
def test_full_names_totals_and_several_lines_per_day(db, go):  # noqa: F811
    r = go("eld", "Vehicle,Date,State,Miles\nT24-1,03/10/2031,Illinois,100\nT24-1,03/10/2031,Illinois,50\nT24-1,03/10/2031,Total,150\nT24-1,03/10/2031,Nowhere,9\n")
    assert miles(db) == {("T24-1", "IL"): 150} and r["errors"] == 1 and "Nowhere" in r["error_rows"][0]["error"]


@needs_db
def test_a_quarter_after_its_months_is_refused(db, go):  # noqa: F811
    head = "Vehicle,Start Date,End Date,State,Miles\n"
    first = go("eld", head + "T24-1,03/01/2031,03/31/2031,IL,100\n")
    quarter = head + "T24-1,01/01/2031,03/31/2031,IL,300\n"
    r = go("eld", quarter)
    assert r["inserted"] == 0 and "already has ELD miles for Mar 01" in r["error_rows"][0]["error"]
    db.c.execute("update import_batches set voided_at = now(), void_reason = 'x' where id = any(%s)", ([first["batch_id"], r["batch_id"]],))
    assert go("eld", quarter)["inserted"] == 1 and miles(db) == {("T24-1", "IL"): 300}


@needs_db
def test_no_period_says_what_is_missing(db, go):  # noqa: F811
    assert "period" in go("eld", "Vehicle,State,Miles\nT24-1,IL,5\n")["error"]


@needs_db
def test_products_side_by_side_add_up_to_the_receipt(db, go):  # noqa: F811
    r = go("tcs", "Card Number,Date,City,State,Tractor Gallons,Tractor Amount,Reefer Gallons,Reefer Amount,DEF Gallons,DEF Amount,Total,Odometer\n"
                  "5555,03/10/2031 10:00,Joliet,IL,100,400.00,20,80.00,5,20.00,497.50,N/A\n5555,03/11/2031 10:00,Joliet,IL,50,200.00,,,,,200.00,\n")
    assert r["errors"] == 0, r
    rows = db.q("select product, gallons, amount_cents, tractor_gal, reefer_gal, def_gal from fuel_tx where card_last4 = '5555' order by ts, amount_cents desc")
    assert [(x["product"], x["amount_cents"]) for x in rows] == [("diesel", 40000), ("reefer", 8000), ("def", 2000), ("other", -250), ("diesel", 20000)]
    assert (rows[0]["tractor_gal"], rows[1]["reefer_gal"], rows[2]["def_gal"]) == (100, 20, 5)


@needs_db
def test_refunded_fill(db, go):  # noqa: F811
    r = go("tcs", "Card Number,Date,State,Item,Gallons,Amount\n5555,03/10/2031,IL,Diesel,100,400.00\n5555,03/12/2031,IL,Diesel,-100,-400.00\n")
    assert r["errors"] == 0 and db.v("select sum(amount_cents)::int from fuel_tx where card_last4 = '5555'") == 0
