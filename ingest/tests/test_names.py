"""One broker under different spellings: recognized, questioned, merged."""
import psycopg
import pytest

from ingest import names
from ingest.insights import duplicate_customers
from ingest.tests.test_db_0024 import URL, db  # noqa: F401

needs_db = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")


@pytest.mark.parametrize("a,b", [
    ("C.H. Robinson Worldwide, Inc.", "CH ROBINSON WORLDWIDE INC"), ("C H Robinson", "C.H. Robinson Company"), ("J.B. Hunt Transport", "JB Hunt Transport, L.L.C."),
    ("Landstar", "Land Star"), ("The Example Group", "Example Group LLC"), ("A & B Freight", "A and B Freight Co."), ("Café Freight", "CAFE FREIGHT")])
def test_same(a, b):
    assert names.same(a, b) and names.alike(a, b)


@pytest.mark.parametrize("a,b", [("Coyote Logistics", "Coyote"), ("Echo Global Logistics", "Echo Logistics LLC"), ("Schnieder National", "Schneider National")])
def test_alike_is_only_a_question(a, b):
    assert names.alike(a, b) and not names.same(a, b)


@pytest.mark.parametrize("a,b", [
    ("Global Logistics", "Global Freight"), ("Total Quality Logistics", "Total Transport"), ("American Freight", "National Freight"), ("XPO", "XYZ"),
    ("", "Coyote"), (None, None), ("Blue Line Transport", "Red Line Transport"), ("LLC", "Inc")])
def test_different(a, b):
    assert not names.same(a, b) and not names.alike(a, b)


def test_mc_decides_before_the_name():
    saved = [{"id": 1, "name": "Coyote Logistics", "mc": "MC-0561135"}, {"id": 2, "name": "Echo", "mc": None}]
    assert names.find(saved, "Some Other Name", "561135")[0]["id"] == 1
    assert names.find(saved, "Coyote", "999999") == (None, [])            # another MC number: another company
    assert names.find(saved, "Coyote")[1][0]["id"] == 1
    assert names.duplicates([{"id": 1, "name": "Coyote", "mc": "1"}, {"id": 2, "name": "Coyote Logistics", "mc": "2"}]) == []
    assert duplicate_customers([{"id": 4, "name": "Coyote Logistics", "mc": "2"}, {"id": 3, "name": "Coyote", "mc": None}])[0]["evidence"] == {"keep_id": 3, "duplicate_id": 4}


@needs_db
def test_merge_moves_everything_and_the_old_spelling_still_works(db):  # noqa: F811
    keep = db.v("insert into customers (name, email) values ('T36 Coyote', 'ap@example.test') returning id")
    dup = db.v("insert into customers (name, mc, email) values ('T36 Coyote Logistics', '363636', 'x@example.test') returning id")
    older = db.v("insert into customers (name) values ('T36 Kyote') returning id")
    db.c.execute("select app.merge_customers(%s, %s)", (dup, older))
    load = db.load(db.t1, db.anna, 1000, customer_id=dup)
    inv = db.v("insert into invoices (entity_id, customer_id, invoice_number, due_date) values (%s, %s, 'T36-1', current_date) returning id", db.ent, dup)
    assert db.v("select app.merge_customers(%s, %s)", keep, dup) == {"loads": 1, "invoices": 1}
    assert db.v("select customer_id from loads where id = %s", load) == keep == db.v("select customer_id from invoices where id = %s", inv)
    k = db.q("select mc, email, active from customers where id = %s", keep)[0]
    assert (k["mc"], k["email"], k["active"]) == ("363636", "ap@example.test", True)
    for spelling in ("T36 Coyote Logistics, LLC", "T36 Kyote", "T36 COYOTE"):
        assert names.find(names.saved(db.c), spelling)[0]["id"] == keep


@needs_db
def test_merge_refuses(db):  # noqa: F811
    a = db.v("insert into customers (name, mc) values ('T36 A', '1') returning id")
    b = db.v("insert into customers (name, mc) values ('T36 B', '2') returning id")
    for x, y, why in ((a, b, "different MC"), (a, a, "two different"), (a, 999999999, "not found")):
        with pytest.raises(psycopg.errors.RaiseException, match=why), db.c.transaction():
            db.c.execute("select app.merge_customers(%s, %s)", (x, y))
