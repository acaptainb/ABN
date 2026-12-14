"""Migration 0033: factoring. Rolled back; see test_db_0024 for setup."""
from datetime import date, timedelta

import psycopg
import pytest

from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

T = date.today()
D = T - timedelta(days=40)


@pytest.fixture
def f(db):  # noqa: F811
    db.cust = db.v("insert into customers (name) values ('T33 Broker') returning id")
    db.otr = db.v("insert into factoring_companies (name, advance_pct, fee_pct, recourse_days) values ('T33 Factor', 90, 3, 45) returning id")
    db.n = 0

    def invoice(cents, status="sent", entity=None):
        db.n += 1
        i = db.v("insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date, status) values (%s,%s,%s,%s,%s,%s) returning id",
                 entity or db.ent, db.cust, f"T33-{db.n}", D, D + timedelta(days=30), status)
        db.c.execute("insert into invoice_lines (invoice_id, description, amount_cents) values (%s, 'x', %s)", (i, cents))
        return i
    db.invoice = invoice
    db.submit = lambda *ids, day=D: db.v("select app.factor_submit(%s, %s::bigint[], %s)", db.otr, list(ids), day)
    db.item = lambda inv: db.q("select * from factoring_items where invoice_id = %s order by id desc", inv)[0]
    db.overhead = lambda: int(db.v("select coalesce(sum(overhead_cents), 0) from month_overhead where entity_id = %s", db.ent))
    return db


def no(db, text, sql, *a):  # noqa: F811
    with pytest.raises(psycopg.errors.RaiseException, match=text), db.c.transaction():
        db.c.execute(sql, a)


def test_whole_life_and_every_cent(f):
    inv = f.invoice(123_457)
    b = f.submit(inv)
    x = f.item(inv)
    assert (x["status"], x["advance_cents"], x["fee_cents"], x["reserve_cents"]) == ("submitted", 111_111, 3_704, 8_642)
    assert f.overhead() == 0                                              # nothing charged before it's funded
    assert f.v("select app.factor_fund(%s, %s, 1500)", b, D) == 111_111 - 1_500
    assert f.overhead() == 3_704 + 1_500
    bal = f.q("select * from factoring_balances where company_id = %s", f.otr)[0]
    assert (bal["open_invoices"], bal["open_cents"], bal["advanced_cents"], bal["reserve_cents"]) == (1, 123_457, 111_111, 8_642)
    assert f.v("select display_status from invoice_balances where invoice_id = %s", inv) == "overdue"         # the broker still owes it
    f.c.execute("select app.factor_settle(%s, %s)", (x["id"], T))
    x = f.item(inv)
    assert (x["status"], x["collected_cents"], x["reserve_paid_cents"], x["closing_fee_cents"]) == ("settled", 123_457, 8_642, 0)
    assert f.v("select display_status from invoice_balances where invoice_id = %s", inv) == "paid"
    # cash received + everything charged = the invoice
    assert (111_111 - 1_500) + 8_642 + f.overhead() == 123_457
    no(f, "already closed", "select app.factor_settle(%s, %s)", x["id"], T)


def test_factor_keeps_more_than_agreed(f):
    inv = f.invoice(100_000)
    f.v("select app.factor_fund(%s, %s)", f.submit(inv), D)
    f.c.execute("select app.factor_settle(%s, %s, null, 6000)", (f.item(inv)["id"], T))     # reserve was 7,000
    assert f.item(inv)["closing_fee_cents"] == 1_000 and f.overhead() == 4_000


def test_broker_pays_short(f):
    inv = f.invoice(100_000)
    f.v("select app.factor_fund(%s, %s)", f.submit(inv), D)
    i = f.item(inv)["id"]
    no(f, "more than the broker paid", "select app.factor_settle(%s, %s, 95000, 6000)", i, T)
    no(f, "less than the advance", "select app.factor_settle(%s, %s, 80000)", i, T)
    f.c.execute("select app.factor_settle(%s, %s, 95000)", (i, T))
    assert f.item(inv)["reserve_paid_cents"] == 2_000 and f.overhead() == 3_000
    assert f.v("select balance_cents from invoice_balances where invoice_id = %s", inv) == 5_000          # the short pay stays visible


def test_charge_back_then_sell_again(f):
    inv = f.invoice(100_000)
    f.v("select app.factor_fund(%s, %s)", f.submit(inv), D)
    f.c.execute("select app.factor_charge_back(%s, %s, 500, 'broker closed')", (f.item(inv)["id"], T))
    assert f.item(inv)["status"] == "charged_back" and f.overhead() == 3_500
    assert f.v("select balance_cents from invoice_balances where invoice_id = %s", inv) == 100_000
    f.submit(inv, day=T)
    assert f.item(inv)["status"] == "submitted"


def test_what_cannot_be_sold(f):
    ok, draft = f.invoice(1000), f.invoice(1000, "draft")
    other = f.v("insert into entities (name, short_name) values ('T33b', 'T33b') returning id")
    sql = "select app.factor_submit(%s, %s::bigint[], %s)"
    no(f, "only sent", sql, f.otr, [draft], D)
    no(f, "same company", sql, f.otr, [ok, f.invoice(1000, entity=other)], D)
    no(f, "at least one", sql, f.otr, [], D)
    no(f, "future", sql, f.otr, [ok], T + timedelta(days=5))
    b = f.submit(ok, ok)                                                  # the same one twice counts once
    assert f.v("select count(*) from factored_invoices where batch_id = %s", b) == 1
    no(f, "already with", sql, f.otr, [ok], D)
    no(f, "factoring company", "update invoices set status = 'void' where id = %s", ok)
    no(f, "factoring company", "insert into invoice_lines (invoice_id, description, amount_cents) values (%s, 'more', 5)", ok)
    no(f, "isn't funded", "select app.factor_settle(%s, %s)", f.item(ok)["id"], D)
    f.c.execute("select app.factor_cancel(%s)", (b,))
    f.c.execute("update invoices set status = 'void' where id = %s", (ok,))


def test_deposit_must_match_and_closed_months_stay_closed(f):
    inv = f.invoice(100_000)
    b = f.submit(inv)
    wrong, right = f.bank(90_000), f.bank(88_000)
    no(f, r"\$90,000\.00|\$900\.00", "select app.factor_fund(%s, %s, 2000, %s)", b, D, wrong)
    assert f.v("select app.factor_fund(%s, %s, 2000, %s)", b, D, right) == 88_000
    f.c.execute("insert into month_locks (month) values (date_trunc('month', %s::date)::date) on conflict do nothing", (T,))
    no(f, "is closed", "select app.factor_settle(%s, %s)", f.item(inv)["id"], T)


def test_warnings(f):
    late, ours = f.invoice(100_000), f.invoice(100_000)
    f.v("select app.factor_fund(%s, %s)", f.submit(late, ours), D)         # 40 of 45 days
    p = f.v("insert into customer_payments (customer_id, received_on, amount_cents, created_at) values (%s, %s, 100000, now() + interval '1 second') returning id", f.cust, T)
    f.c.execute("insert into payment_allocations (payment_id, invoice_id, amount_cents) values (%s, %s, 100000)", (p, ours))
    f.c.execute("select app.run_factoring()")
    titles = [r["title"] for r in f.q("select title from notifications where kind = 'factoring' and user_id = %s", f.owner)]
    assert any("hasn't paid T33 Factor for invoice T33-1" in t for t in titles) and any("T33-2 was sold" in t for t in titles)


def test_needs_finance_rights(f):
    inv = f.invoice(1000)
    role = f.v("insert into roles (key, name, perms) values ('t33', 'T33 dispatch', '{dispatch.view,dispatch.edit}') returning id")
    uid = f.v("insert into users (name, email, role_id) values ('T33', 't33@example.test', %s) returning id", role)
    f.c.execute("select set_config('app.user_id', %s, true)", (str(uid),))
    no(f, "role can't", "select app.factor_submit(%s, %s::bigint[], %s)", f.otr, [inv], D)
    assert f.q("select * from factoring_balances") == []


def test_invoice_pdf_tells_the_broker_whom_to_pay(f):
    import io

    from pypdf import PdfReader

    from ingest import billing
    f.c.execute("update factoring_companies set remit_to = E'PO Box 33\\nAtlanta, GA' where id = %s", (f.otr,))
    inv = f.invoice(1000)

    def text():
        return PdfReader(io.BytesIO(billing.build(f.c, inv)["pdf"])).pages[0].extract_text()
    assert "Pay only to" not in text()
    b = f.submit(inv)
    assert "Pay only to" in text() and "T33 Factor" in text() and "PO Box 33" in text()
    f.c.execute("select app.factor_cancel(%s)", (b,))
    assert "Pay only to" not in text()


def test_weekly_report_shows_the_reserve(f):
    from ingest import reports
    f.v("select app.factor_fund(%s, %s)", f.submit(f.invoice(100_000)), D)
    made = reports.week_money(f.c, date(2031, 3, 10), date(2031, 3, 16))
    assert ["T33 Factor", "1", "$70", "$30" if D.year == T.year else "$0"] in next(s for s in made[2] if s["title"] == "Factoring")["rows"]
