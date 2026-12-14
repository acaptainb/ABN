"""Migration 0066: broker credit limit. Rolled back; see test_db_0024."""
from datetime import date, timedelta

from ingest.tests.test_db_0024 import D, db, pytestmark  # noqa: F401


def invoice(f, cust, no, cents, due=D + timedelta(days=30), status="sent", load=None):
    i = f.v("insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date, status) values (%s,%s,%s,%s,%s,%s) returning id",
            f.ent, cust, no, due - timedelta(days=30), due, status)
    f.c.execute("insert into invoice_lines (invoice_id, description, amount_cents, load_id) values (%s, 'x', %s, %s)", (i, cents, load))
    return i


def warn(f, cust, cents):
    return f.v("select app.broker_warn(%s, %s)", cust, cents)


def exposure(f, cust):
    return f.q("select * from app.broker_exposure(%s)", cust)


def test_broker_credit_limit_warns_but_does_not_block(db):  # noqa: F811
    cust = db.v("insert into customers (name, credit_limit_cents) values ('T66 Broker', 100000) returning id")
    invoice(db, cust, "T66-1", 80_000)
    invoice(db, cust, "T66-void", 500_000, due=date(2020, 1, 1), status="void")
    assert exposure(db, cust) == [{"open_cents": 80_000, "overdue_cents": 0, "open_loads": 0}]
    assert warn(db, cust, 20_000) is None                                  # exactly at the limit is not over it
    assert warn(db, cust, 30_000) == "T66 Broker would be at $1,100.00, over the $1,000.00 credit limit."

    db.c.execute("update customers set credit_limit_cents = null where id = %s", (cust,))
    assert warn(db, cust, 30_000) is None

    billed, unbilled = [db.load(db.t1, db.anna, c, status="delivered", customer_id=cust) for c in (10_000, 20_000)]
    db.load(db.t1, db.anna, 30_000, status="in_transit", customer_id=cust)
    invoice(db, cust, "T66-2", 10_000, due=date(2020, 1, 1), load=billed)  # past due, and takes one load off the open count
    invoice(db, cust, "T66-3", 20_000, status="void", load=unbilled)       # a void invoice does not
    assert exposure(db, cust) == [{"open_cents": 90_000, "overdue_cents": 10_000, "open_loads": 1}]
    assert warn(db, cust, 0) is None                                       # no cap, no warning, even past due
    db.c.execute("update customers set credit_limit_cents = 100000 where id = %s", (cust,))
    assert warn(db, cust, 0) == "T66 Broker has $100.00 past due."
    assert warn(db, cust, 30_000) == "T66 Broker would be at $1,200.00, over the $1,000.00 credit limit, and $100.00 is already past due."

    db.c.execute("reset role")
    db.c.execute("set local role abn_ai")
    assert warn(db, cust, 0) == "T66 Broker has $100.00 past due."
