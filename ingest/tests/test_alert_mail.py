"""Notifications by email. No mail server is contacted: smtplib is replaced. Database parts are rolled back (see test_db_0024)."""
import smtplib

import psycopg
import pytest

from ingest import alert_mail
from ingest.tests.test_db_0024 import URL, db  # noqa: F401

needs_db = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")
ITEM = {"email": "me@example.test", "title": "Truck 5\r\nBcc: x@example.test", "body": "Late", "link": "/dispatch/loads/1", "severity": "high", "kind": "late_risk", "dedupe_key": "k"}


def test_message_has_one_recipient_and_no_smuggled_headers():
    m = alert_mail.message("office@example.test", [ITEM, {**ITEM, "title": "Second", "severity": "info", "link": "javascript:x"}], "https://abn.example.test")
    assert m["To"] == "me@example.test" and m["Bcc"] is None and m["Subject"] == "ABN: Truck 5 Bcc: x@example.test and 1 more"
    text = m.get_content()
    assert "URGENT: Truck 5" in text and "https://abn.example.test/dispatch/loads/1" in text and "javascript" not in text


def test_smtp_host():
    assert alert_mail.smtp_host("imap.gmail.com") == "smtp.gmail.com" and alert_mail.smtp_host("mail.example.test") == "mail.example.test"


class Smtp:
    sent, fail, refuse = [], False, False

    def __init__(self, host, port, timeout):
        assert (host, port) == ("smtp.gmail.com", 465)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def login(self, user, pw):
        if Smtp.fail:
            raise smtplib.SMTPAuthenticationError(535, b"no")
        assert pw == "app-pass"

    def send_message(self, m):
        if Smtp.refuse:
            raise smtplib.SMTPRecipientsRefused({})
        Smtp.sent.append(m)


@pytest.fixture
def mail(db, monkeypatch):  # noqa: F811
    """The company with one mailbox and nothing else waiting. Commits inside run() must not keep anything: they're switched off."""
    Smtp.sent, Smtp.fail, Smtp.refuse = [], False, False
    alert_mail._wait_until.clear()
    monkeypatch.setattr(smtplib, "SMTP_SSL", Smtp)
    db.c.execute("delete from notifications")                     # whatever the app left in the scratch database
    db.c.execute("delete from mailboxes")
    db.c.execute("insert into mailboxes (address, app_password) values ('office@example.test', 'app-pass')")
    db.c.execute("select set_config('app.worker', '1', true)")

    class NoCommit:
        execute = staticmethod(db.c.execute)
        commit = staticmethod(lambda: None)
        rollback = staticmethod(lambda: None)
    db.run = lambda: alert_mail.run(NoCommit)
    return db


def notice(db, key, sev="info", kind="late_risk", ago="2 minutes"):  # noqa: F811
    db.c.execute("reset role")
    db.c.execute("select app.notify(app.org_id(), '{}', %s, %s, 'body', '/x', %s, %s, %s)", (kind, f"Notice {key}", sev, key, db.owner))
    db.c.execute("update notifications set created_at = now() - %s::interval where dedupe_key = %s and user_id = %s", (ago, key, db.owner))
    db.c.execute("set local role abn_app")


def turn_on(db, kind="late_risk", since="1 hour"):  # noqa: F811
    db.c.execute("select app.set_email_pref(%s, true)", (kind,))
    db.c.execute("reset role")
    db.c.execute("update notification_prefs set email_since = now() - %s::interval where user_id = %s and kind = %s", (since, db.owner, kind))
    db.c.execute("set local role abn_app")


@needs_db
def test_off_until_turned_on_and_sent_once(mail):
    notice(mail, "m1")
    assert mail.run() == {} and Smtp.sent == []
    turn_on(mail)
    notice(mail, "m2")
    assert mail.run() == {"emails": 1, "refused": 0}
    assert Smtp.sent[0]["To"] == mail.v("select email from users where id = %s", mail.owner) and "1 more" in Smtp.sent[0]["Subject"]
    assert mail.run() == {}
    notice(mail, "m3")
    assert mail.run() == {}                                       # not urgent, and the last email was just now
    notice(mail, "m4", "high")
    assert mail.run()["emails"] == 1 and "URGENT: Notice m4" in Smtp.sent[1].get_content() and "Notice m3" in Smtp.sent[1].get_content()
    mail.c.execute("select app.set_email_pref('late_risk', false)")
    notice(mail, "m5", "high")
    assert mail.run() == {}


@needs_db
def test_old_notifications_are_not_sent_after_turning_on(mail):
    notice(mail, "o1", "high", ago="30 minutes")
    turn_on(mail, since="5 minutes")
    assert mail.run() == {}


@needs_db
def test_wrong_password_waits_and_nothing_is_lost(mail):
    turn_on(mail)
    notice(mail, "f1", "high")
    Smtp.fail = True
    with pytest.raises(RuntimeError, match="30 minutes"):
        mail.run()
    Smtp.fail = False
    assert mail.run() == {}                                       # still pausing
    alert_mail._wait_until.clear()
    assert mail.run()["emails"] == 1


@needs_db
def test_bad_address_is_not_retried(mail):
    turn_on(mail)
    notice(mail, "r1", "high")
    Smtp.refuse = True
    assert mail.run() == {"emails": 0, "refused": 1} and mail.run() == {}


@needs_db
def test_only_the_worker_and_only_through_the_function(db):  # noqa: F811
    for sql in ("select * from app.email_take()", "select app.email_failed('{1}')", "update notification_prefs set email_since = now()"):
        with pytest.raises((psycopg.errors.RaiseException, psycopg.errors.InsufficientPrivilege)), db.c.transaction():
            db.c.execute(sql)
    db.c.execute("insert into notification_prefs (kind, in_app) values ('t32', false) on conflict (user_id, kind) do update set in_app = excluded.in_app")       # what the page does today
