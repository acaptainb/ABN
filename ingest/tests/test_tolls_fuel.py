"""Toll and fuel importers, station time zones, and rule T1 — no database."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from ingest.common import RowError
from ingest.importers.base import Context
from ingest.importers.fuel import TcsImporter
from ingest.importers.tolls import TollImporter, tag
from ingest.rules import t1_tolls
from ingest.timezones import tz_for

UTC = timezone.utc


def parse(imp, rows):
    ctx = Context(conn=None)
    m = imp.mapping(rows, ctx)
    assert not m.missing
    return [r for row in rows[m.header_row + 1:] for r in imp.parse(m, row, ctx)]


FUEL = ["Card Number", "Transaction Date", "Transaction Time", "State", "Item", "Quantity", "Amount", "Reefer Gallons"]


def test_fuel_time_is_the_stations_local_time():
    ca, ny, unknown, bare = parse(TcsImporter(), [FUEL,
        ["1234", "11/10/2026", "14:00", "ca", "ULSD", "100", "400", ""], ["1234", "11/10/2026", "14:00", "NY", "ULSD", "100", "400", ""],
        ["1234", "11/10/2026", "14:00", "", "ULSD", "100", "400", ""], ["1234", "12/01/2026", "", "NY", "ULSD", "100", "400", ""]])
    assert [r["ts"].astimezone(UTC).hour for r in (ca, ny, unknown)] == [22, 19, 20]
    assert bare["ts"].astimezone(tz_for("IL")).date() == date(2026, 12, 1)       # a bare date must not slip into the day (and month) before
    assert ca["state"] == "CA"


def test_fuel_split_between_tanks():
    row = lambda g, r: ["1234", "11/10/2026", "14:00", "IL", "ULSD", g, "400", r]  # noqa: E731
    both, one = parse(TcsImporter(), [FUEL, row("130", "30"), row("130", "")])
    assert (both["tractor_gal"], both["reefer_gal"]) == (Decimal(100), Decimal(30))
    assert (one["tractor_gal"], one["reefer_gal"]) == (None, None)                # the database counts it all as tractor fuel
    with pytest.raises(RowError):
        parse(TcsImporter(), [FUEL, row("20", "30")])


def test_transponder_numbers_compare_equal():
    assert tag("011 0039-8812") == tag("1100398812") == tag(1100398812.0) == "1100398812"


TOLL = ["Transponder", "Transaction Date", "Transaction Time", "Agency", "Exit Plaza", "State", "Amount", "Description"]


def test_toll_file_negative_tolls_and_payments():
    rows = parse(TollImporter(), [TOLL,
        ["0011", "11/10/2026", "10:00:00", "ISTHA", "Plaza 9", "IL", "-$7.20", "TOLL"], ["0011", "11/10/2026", "10:00:00", "ISTHA", "Plaza 9", "IL", "-$7.20", "TOLL"],
        ["0011", "11/10/2026", "12:00:00", "ISTHA", "Plaza 9", "IL", "$7.20", "TOLL CREDIT"], ["", "11/11/2026", "", "", "", "", "$500.00", "Account Replenishment"]])
    assert [(r["amount_cents"], r["seq"]) for r in rows] == [(720, 1), (720, 2), (-720, 1)]
    assert rows[0]["transponder"] == "11" and rows[0]["has_time"]


def test_toll_with_only_a_date():
    r, = parse(TollImporter(), [["Tag", "Date", "Amount"], ["55", "11/10/2026", "3.00"]])
    assert not r["has_time"] and r["amount_cents"] == 300


def toll(i, minute=0, **kw):
    ts = datetime(2026, 11, 10, 15, tzinfo=UTC) + timedelta(minutes=minute)
    return dict(id=i, ts=ts, has_time=True, day=ts.date(), truck_id=1, unit_no="101", transponder="11", plate=None, agency="A", plaza="P", state="IL",
                amount_cents=700, has_load=True) | kw


def test_t1():
    d = lambda *ts: t1_tolls.detect(list(ts), {})  # noqa: E731
    assert d(toll(1), toll(2, 60)) == []                                          # an hour apart: two real crossings
    assert [a.key for a in d(toll(1), toll(2, 3))] == ["twice:1:2"]
    assert d(toll(1, has_time=False), toll(2, has_time=False)) == []
    assert d(toll(1), toll(2, 3, amount_cents=-700)) == []                        # a refund isn't a second charge
    idle = d(toll(1, has_load=False), toll(2, 60, has_load=False))
    assert len(idle) == 1 and idle[0].amount_cents == 1400 and idle[0].truck_id == 1
    assert d(toll(1, has_load=False, amount_cents=300)) == []
    unknown = d(toll(1, truck_id=None), toll(2, 60, truck_id=None))
    assert [a.key for a in unknown] == ["unknown:11:2026-11"] and unknown[0].amount_cents == 1400
