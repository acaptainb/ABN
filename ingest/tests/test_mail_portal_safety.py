"""Migrations 0056 and 0062: who can read what, and emails that go out once. No mail server is contacted. Rolled back; see test_db_0024."""
import smtplib
from datetime import date, timedelta

import pytest

from ingest import alert_mail, broker_mail
from ingest.tests.test_alert_mail import Smtp, mail  # noqa: F401
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401
from ingest.tests.test_safety import act_as, user

T = date.today()


def ask(f, to, kind="invite", body="Click https://x.test/link/SECRET"):
    return f.v("insert into outbound_emails (recipient, kind, subject, body_text, link_url) values (%s, %s, 'Hello\r\nBcc: x@x.test', %s, 'https://x.test/link/SECRET') returning id", to, kind, body)


def email_of(f, uid):
    f.c.execute("reset role")
    e = f.v("select email from users where id = %s", uid)
    f.c.execute("set local role abn_app")
    return e


def test_nobody_reads_a_reset_link_back(db):  # noqa: F811
    dispatcher = user(db, "{dispatch.view,dispatch.edit,settings.view}")
    db.c.execute("update people set email = 'td@example.test' where id = %s", (db.anna,))   # the address rule runs before row security
    i = ask(db, email_of(db, db.owner), "reset")
    for who in (db.owner, dispatcher):
        act_as(db, who)
        assert "permission denied" in db.fails("select body_text from outbound_emails") and "permission denied" in db.fails("select link_url from outbound_emails")
    assert db.q("select id from outbound_emails where id = %s", i) == []                               # a dispatcher doesn't even see that there is one
    assert "row-level security" in db.fails("insert into outbound_emails (recipient, kind, subject, body_text) values ('td@example.test', 'reset', 's', 'b')")
    act_as(db, db.owner)
    assert db.q("select recipient, subject from outbound_emails where id = %s", i)[0]["subject"] == "Hello Bcc: x@x.test"


def test_only_our_own_people_get_mail_from_abn_itself(db):  # noqa: F811
    db.c.execute("update people set email = ' Anna@Drivers.test ' where id = %s", (db.anna,))
    assert ask(db, "anna@drivers.test", "pod_chaser")
    db.v("insert into customers (name, email) values ('T62 Broker', 'pay@broker.test') returning id")
    for bad in ("pay@broker.test", "a@b.test, c@d.test", "nobody"):
        assert db.fails("insert into outbound_emails (recipient, kind, subject, body_text) values (%s, 'other', 's', 'b')", bad)


def queue(f):
    class NoCommit:
        execute, commit, rollback = staticmethod(f.c.execute), staticmethod(lambda: None), staticmethod(lambda: None)
    return alert_mail.queue(NoCommit)


def state(f, i):
    f.c.execute("reset role")
    r = f.q("select status, body_text, link_url, attempts from outbound_emails where id = %s", i)[0]
    f.c.execute("set local role abn_app")
    return r


def test_sent_once_then_erased(mail):  # noqa: F811
    i = ask(mail, email_of(mail, mail.owner))
    assert queue(mail) == {"asked_for": 1} and queue(mail) == {}
    assert [m["Subject"] for m in Smtp.sent] == ["Hello Bcc: x@x.test"] and "SECRET" in Smtp.sent[0].get_content() and Smtp.sent[0]["Bcc"] is None
    s = state(mail, i)
    assert (s["status"], s["body_text"], s["link_url"]) == ("sent", "", None)
    assert "can be tried again" in mail.fails("update outbound_emails set status = 'queued' where id = %s", i)


def test_mailbox_down_waits_but_an_interrupted_one_is_not_repeated(mail, monkeypatch):  # noqa: F811
    i = ask(mail, email_of(mail, mail.owner))

    class Down(Smtp):
        def login(self, *a): raise smtplib.SMTPServerDisconnected("no")

    class Cut(Smtp):
        def send_message(self, m): raise smtplib.SMTPServerDisconnected("cut")
    for server, want in ((Down, "queued"), (Cut, "failed")):
        monkeypatch.setattr(smtplib, "SMTP_SSL", server)
        alert_mail._wait_until.clear()
        with pytest.raises(RuntimeError):
            queue(mail)
        assert state(mail, i)["status"] == want
    monkeypatch.setattr(smtplib, "SMTP_SSL", Smtp)
    alert_mail._wait_until.clear()
    assert queue(mail) == {}
    mail.c.execute("update outbound_emails set status = 'queued' where id = %s", (i,))                     # a person pressed Retry
    assert queue(mail) == {"asked_for": 1}


def test_old_mail_is_dropped(mail):  # noqa: F811
    i = ask(mail, email_of(mail, mail.owner))
    mail.c.execute("reset role")
    mail.c.execute("update outbound_emails set created_at = now() - interval '25 hours' where id = %s", (i,))
    mail.c.execute("set local role abn_app")
    assert queue(mail) == {} and state(mail, i)["status"] == "cancelled" and state(mail, i)["body_text"] == ""


@pytest.fixture
def broker(db):  # noqa: F811
    db.cust = db.v("insert into customers (name, email, mc) values ('T62 Broker', 'pay@broker.test', 'MC1') returning id")
    db.ld = db.load(db.t1, db.anna, 250_000, customer_id=db.cust, load_number="T62-1")
    db.inv = db.v("insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date) values (%s, %s, 'T62-INV', %s, %s) returning id", db.ent, db.cust, T - timedelta(days=40), T - timedelta(days=10))
    db.c.execute("insert into invoice_lines (invoice_id, load_id, description, amount_cents) values (%s, %s, 'Freight', 250000)", (db.inv, db.ld))
    db.c.execute("update invoices set status = 'sent' where id = %s", (db.inv,))
    return db


def page(f, token):
    f.c.execute("select set_config('app.user_id', '', true)")
    p = f.v("select app.customer_portal(%s)", token)
    act_as(f, f.owner)
    return p


def test_a_dispatcher_cannot_reach_invoices_through_the_customer_page(broker):
    f = broker
    token = f.v("select app.create_customer_portal_link(%s)", f.cust)
    act_as(f, user(f, "{dispatch.view,dispatch.edit}"))
    assert f.q("select token from customer_portal_links where customer_id = %s", f.cust) == []
    assert "finance" in f.fails("select app.create_customer_portal_link(%s)", f.cust)
    act_as(f, f.owner)
    act_as(f, user(f, "{finance.view}"))
    assert "finance" in f.fails("select app.create_customer_portal_link(%s)", f.cust) and len(f.q("select token from customer_portal_links where customer_id = %s", f.cust)) == 1
    p = page(f, token)
    assert [i["balance_cents"] for i in p["invoices"]] == [250_000] and p["invoices"][0]["pay_to"] is None and "revenue" not in str(p) and "T24 Anna" not in str(p)
    assert page(f, token[:-1] + "x") is None


def test_a_sold_invoice_says_whom_to_pay(broker):
    f = broker
    token = f.v("select app.create_customer_portal_link(%s)", f.cust)
    assert "Please send the payment to" not in broker_mail.customer_text(f.c, "invoice", f.inv, False)["body"]
    fc = f.v("insert into factoring_companies (name, remit_to, advance_pct, fee_pct) values ('T62 Factor', E'PO Box 1\nOmaha, NE', 90, 3) returning id")
    f.c.execute("select app.factor_submit(%s, %s, current_date)", (fc, [f.inv]))
    assert page(f, token)["invoices"][0]["pay_to"] == "T62 Factor, PO Box 1, Omaha, NE"
    body = broker_mail.customer_text(f.c, "invoice", f.inv, False)["body"]
    assert "Please send the payment to:\nT62 Factor\nPO Box 1" in body and "$2,500.00 was due on" in body


def test_the_page_follows_a_merged_customer_and_a_corrected_load(broker):
    f = broker
    token = f.v("select app.create_customer_portal_link(%s)", f.cust)
    f.c.execute("insert into loads (source, trip_id, load_number, entity_id, customer_id, pu_date, status, revenue_cents, corrects_id) values ('dispatch', 'T62-1b', 'T62-1 fixed', %s, %s, current_date, 'completed', 1, %s)", (f.ent, f.cust, f.ld))
    assert [x["load_number"] for x in page(f, token)["loads"]] == ["T62-1 fixed"]
    keep = f.v("insert into customers (name) values ('T62 Broker Inc') returning id")
    f.c.execute("select app.merge_customers(%s, %s)", (keep, f.cust))
    p = page(f, token)
    assert p["customer"]["name"] == "T62 Broker Inc" and len(p["invoices"]) == 1
    f.c.execute("update customer_portal_links set revoked_at = now() where token = %s", (token,))
    assert page(f, token) is None


def test_customer_email_texts(broker):
    f = broker
    say = lambda kind, i, draft=False: broker_mail.customer_text(f.c, kind, i, draft)  # noqa: E731
    t = say("invoice", f.inv)
    assert t["to"] == "pay@broker.test" and "payment overdue" in t["subject"] and t["attach"][1].startswith(b"%PDF")
    f.c.execute("delete from settings where key = 'app_url'")
    assert "public address" in say("portal", f.cust)["error"]                                              # never a link that only works on this computer
    f.c.execute("insert into settings (key, value) values ('app_url', '\"https://abn.example.test\"')")
    assert "…" in say("portal", f.cust)["body"] and f.v("select count(*) from customer_portal_links where customer_id = %s", f.cust) == 0   # reading the text makes no link
    assert "https://abn.example.test/customer/" in say("portal", f.cust, True)["body"] and f.v("select count(*) from customer_portal_links where customer_id = %s", f.cust) == 1
    f.c.execute("update invoices set status = 'void' where id = %s", (f.inv,))
    assert say("invoice", f.inv)["error"] == "This invoice is void"


def test_push_only_to_push_services(db):  # noqa: F811
    for url, ok in (("https://fcm.googleapis.com/fcm/send/a", True), ("https://web.push.apple.com/a", True), ("https://wns2-bl2p.notify.windows.com/w/?t=a", True), ("https://updates.push.services.mozilla.com/wpush/v2/a", True),
                    ("https://192.168.1.1/", False), ("https://fcm.googleapis.com.evil.test/a", False), ("http://fcm.googleapis.com/a", False), ("https://evil.test/?https://fcm.googleapis.com/", False)):
        failed = db.fails("insert into push_subscriptions (endpoint, p256dh, auth) values (%s, 'p', 'a')", url)
        assert (failed is None) is ok, url


def test_public_forms_have_a_limit(db):  # noqa: F811
    db.c.execute("insert into org_sites (slug, published) values ('t62-site', true) on conflict (org_id) do update set slug = excluded.slug, published = true")
    db.c.execute("reset role")
    db.c.execute("delete from website_inquiries")
    db.c.execute("set local role abn_app")
    send = "select app.submit_site_inquiry('t62-site', 'quote', 'Bob Broker', null, 'b@b.test', null, null, 'Need a truck')"
    for _ in range(30):
        db.c.execute(send)
    assert "Please call us" in db.fails(send)


def test_worker_state(db):  # noqa: F811
    db.c.execute("reset role")
    db.c.execute("delete from worker_heartbeats")
    assert db.v("select app.worker_state()") == "never"
    for ago, want in (("10 minutes", "stopped"), ("1 minute", "ok")):
        db.c.execute("insert into worker_heartbeats (org_id, worker, beat_at, status) values (1, 'worker', now() - %s::interval, 'ok') on conflict (org_id, worker) do update set beat_at = excluded.beat_at", (ago,))
        assert db.v("select app.worker_state()") == want
