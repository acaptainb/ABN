from datetime import date

import pytest

from ingest.common import RowError, cents, last4, map_columns, parse_date, read_table
from ingest.importers.fuel import product_of
from ingest.importers.loads import status_of


def test_cents_never_float():
    assert cents("$1,234.56") == 123456
    assert cents("(12.00)") == -1200
    assert cents("-0.10") == -10
    assert cents("0.1") == 10
    assert cents("") is None
    assert cents(19.99) == 1999


def test_dates():
    assert parse_date("11/03/2026") == date(2026, 11, 3)
    assert parse_date("2026-11-03") == date(2026, 11, 3)
    assert parse_date("11/3/26") == date(2026, 11, 3)
    with pytest.raises(RowError):
        parse_date("next tuesday")


def test_last4():
    assert last4("7083 0500 1234 5678") == "5678"
    with pytest.raises(RowError):
        last4("12")


def test_header_found_below_title_block():
    rows = [["TCS Fuel Card Report"], ["Period: Nov 2026"], [], ["Card Number", "Transaction Date", "Item", "Quantity", "Amount"], ["1234", "11/01/2026", "ULSD", "100", "$400.00"]]
    m = map_columns(rows, {"card": ["Card Number"], "date": ["Transaction Date"], "amount": ["Amount"]}, ["card", "date", "amount"])
    assert m.header_row == 3 and not m.missing


def test_products_and_status():
    assert product_of("ULSD #2") == "diesel" and product_of("DEF Bulk") == "def" and product_of("Cash Advance") == "cash_advance"
    assert product_of("Reefer Fuel") == "reefer" and product_of("Energy drink") == "other"
    assert status_of("Completed", 100) == "completed" and status_of("Cancelled", 0) == "canceled_unpaid"
    assert status_of("Cancelled", 5000) == "canceled_paid" and status_of("TONU", 5000) == "tonu"


def test_read_csv(tmp_path):
    p = tmp_path / "x.csv"
    p.write_text("Date,Description,Amount\n11/02/2026,PREPASS,-45.00\n")
    assert read_table(p)[1][1] == "PREPASS"
