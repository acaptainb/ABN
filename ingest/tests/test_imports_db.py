"""Whole imports against the scratch database; rolled back. Made-up files in the layouts people really keep."""
from datetime import datetime, timedelta

import pytest

from ingest.common import CENTRAL
from ingest.importers import IMPORTERS
from ingest.importers.base import run_import
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

HEAD = "Load #,Broker,MC,Pickup Date,Pickup City,Pickup State,Delivery Date,Delivery City,Delivery State,Miles,Rate,Truck,Driver\n"


@pytest.fixture
def go(db, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)         # keep everything inside the test's transaction

    def run(source, text, **kw):
        p = tmp_path / f"{source}{len(list(tmp_path.iterdir()))}.csv"
        p.write_text(text)
        return run_import(IMPORTERS[source](), db.c, p, p.name, "commit", **kw)
    return run


def day(n):
    return (datetime.now(CENTRAL) + timedelta(days=n)).strftime("%m/%d/%Y")


def test_broker_loads_get_their_customer_and_the_right_stage(db, go):  # noqa: F811
    r = go("loads_manual", HEAD
           + f"IM-1,T24 Broker,MC 555111,{day(-9)},Chicago,IL,{day(-8)},Dallas,TX,967,\"$2,450.00\",T24-1,T24 Anna\n"
           + f"IM-2,t24 broker,,{day(-1)},\"Joliet, IL\",,{day(1)},\"Atlanta, GA\",,710,1900,T24-2,\n"
           + f"IM-3,Other Name,555111,{day(3)},Dallas,TX,{day(4)},Memphis,TN,450,1400,NOPE,\n", entity_id=db.ent)
    assert (r["inserted"], r["errors"]) == (3, 0), r
    rows = {x["load_number"]: x for x in db.q("""select l.load_number, c.name, c.mc, l.dispatch_status, l.revenue_cents, l.truck_id, l.person_id,
        (select count(*) from load_stops s where s.load_id = l.id) stops from loads l join customers c on c.id = l.customer_id where l.load_number like 'IM-%%'""")}
    assert {x["name"] for x in rows.values()} == {"T24 Broker"}                  # same name in other letters, same MC under another name
    assert [rows[k]["dispatch_status"] for k in ("IM-1", "IM-2", "IM-3")] == ["completed", "in_transit", "new"]
    assert [rows[k]["stops"] for k in ("IM-1", "IM-2", "IM-3")] == [0, 2, 2]
    assert rows["IM-1"]["person_id"] == db.anna and rows["IM-1"]["revenue_cents"] == 245_000
    assert any("NOPE" in w for w in r["warnings"]) and sum("New customer" in w for w in r["warnings"]) == 1


def test_a_load_already_in_dispatch_is_not_added_twice(db, go):  # noqa: F811
    db.c.execute("""insert into loads (source, status, load_number, entity_id, pu_date, revenue_cents) values ('dispatch', 'completed', 'IM-9', %s, current_date, 100000)""", (db.ent,))
    r = go("loads_manual", HEAD + f"IM-9,T24 Broker,,{day(-2)},Chicago,IL,{day(-1)},Dallas,TX,967,1000,,\n", entity_id=db.ent)
    assert r["inserted"] == 0 and "already in ABN" in r["error_rows"][0]["error"]
    assert db.v("select count(*) from loads where load_number = 'IM-9'") == 1


def test_mudflap_without_a_card_column(db, go):  # noqa: F811
    head = "Date,Driver,Truck,Location,City,State,Gallons,Price Per Gallon,Total Paid\n"
    r = go("mudflap", head + "03/05/2031 14:22,,T24-1,Road Ranger,Rochelle,IL,110.2,3.31,364.76\n"
                           + "03/06/2031 09:00,T24 Bob,,Road Ranger,Rochelle,IL,100,3.31,331.00\n")
    assert (r["inserted"], r["errors"]) == (2, 0), r
    got = db.q("select card_last4, truck_id, person_id from fuel_tx where provider = 'Mudflap' and ts >= '2031-03-01' order by ts")
    assert [(x["card_last4"], x["truck_id"]) for x in got] == [("#T24-1", db.t1), ("#T24 Bob", db.t2)] and got[1]["person_id"] == db.bob
    assert "truck or driver" in go("mudflap", "Date,City,Total Paid\n03/05/2031,Rochelle,10\n")["error"]


def test_preview_is_written_for_people(db, go):  # noqa: F811
    acc = db.v("insert into bank_accounts (institution, nickname, last4, kind, entity_id) values ('T24 Bank', 'Main', '2424', 'checking', %s) returning id", db.ent)
    r = go("bank", "Date,Description,Amount\n03/05/2031,FUEL STOP,-512.33\n", account_id=acc)
    assert r["preview"] == [{"posted date": "2031-03-05", "description": "FUEL STOP", "amount": "-$512.33"}]


FUEL = "Card Number,Date,Time,City,State,Item,Gallons,Amount\n"


def test_corrected_file_after_a_void(db, go):  # noqa: F811
    """Void a bad import, import the corrected file: nothing missing, nothing twice."""
    bad = go("tcs", FUEL + "5555,03/10/2031,10:00,Joliet,IL,Diesel,100,400.00\n5555,03/11/2031,10:00,Joliet,IL,Diesel,50,999.00\n")
    assert bad["inserted"] == 2
    again = go("tcs", FUEL + "5555,03/10/2031,10:00,Joliet,IL,Diesel,100,400.00\n")
    assert (again["inserted"], again["duplicates"]) == (0, 1)                      # still caught while the first import counts
    db.c.execute("update import_batches set voided_at = now(), void_reason = 'wrong amount' where id = %s", (bad["batch_id"],))
    good = go("tcs", FUEL + "5555,03/10/2031,10:00,Joliet,IL,Diesel,100,400.00\n5555,03/11/2031,10:00,Joliet,IL,Diesel,50,200.00\n")
    assert (good["inserted"], good["duplicates"]) == (2, 0)
    live = "select count(*) from fuel_tx f join import_batches b on b.id = f.batch_id and b.voided_at is null where f.card_last4 = '5555'"
    assert db.v(live) == 2
    db.c.execute("update import_batches set voided_at = now(), void_reason = 'x' where id = %s", (good["batch_id"],))
    same = go("tcs", FUEL + "5555,03/10/2031,10:00,Joliet,IL,Diesel,100,400.00\n5555,03/11/2031,10:00,Joliet,IL,Diesel,50,200.00\n")
    assert same.get("inserted") == 2, same                                         # even the very same file


def test_voided_rows_are_gone_everywhere(db, go):  # noqa: F811
    fuel = go("tcs", FUEL + "5555,03/10/2031,10:00,Joliet,IL,Diesel,100,400.00\n")
    loads = go("loads_manual", HEAD + f"IM-V,T24 Broker,,{day(-1)},Joliet,IL,{day(1)},Dallas,TX,900,2000,T24-1,\n", entity_id=db.ent)
    assert db.v("select count(*) from fuel_tx where card_last4 = '5555'") == db.v("select count(*) from loads where load_number = 'IM-V'") == 1
    db.c.execute("update import_batches set voided_at = now(), void_reason = 'x' where id = any(%s)", ([fuel["batch_id"], loads["batch_id"]],))
    assert db.v("select count(*) from fuel_tx where card_last4 = '5555'") == db.v("select count(*) from loads where load_number = 'IM-V'") == 0
    db.c.execute("reset role")
    assert db.v("select dispatch_status from loads where load_number = 'IM-V'") == "cancelled"        # kept, but off the board


def test_an_invoiced_import_cannot_be_voided(db, go):  # noqa: F811
    import psycopg
    r = go("loads_manual", HEAD + f"IM-W,T24 Broker,,{day(-9)},Joliet,IL,{day(-8)},Dallas,TX,900,2000,T24-1,\n", entity_id=db.ent)
    lid, cust = db.q("select id, customer_id from loads where load_number = 'IM-W'")[0].values()
    inv = db.v("insert into invoices (entity_id, customer_id, invoice_number, due_date) values (%s, %s, 'T38-1', current_date) returning id", db.ent, cust)
    db.c.execute("insert into invoice_lines (invoice_id, load_id, description, amount_cents) values (%s, %s, 'x', 200000)", (inv, lid))
    with pytest.raises(psycopg.errors.RaiseException, match="on an invoice"), db.c.transaction():
        db.c.execute("update import_batches set voided_at = now(), void_reason = 'x' where id = %s", (r["batch_id"],))
