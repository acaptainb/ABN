"""Draft emails to brokers. No mail server is contacted. Database parts are rolled back (see test_db_0024)."""
from datetime import datetime, timedelta, timezone

import pytest

from ingest import billing, broker_mail as bm
from ingest.tests.test_db_0024 import URL, db  # noqa: F401

needs_db = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")
NOW = datetime(2026, 12, 14, 20, 0, tzinfo=timezone.utc)          # 2 PM in Chicago
h = lambda n: NOW - timedelta(hours=n)  # noqa: E731


def stop(**kw):
    return dict(kind="pickup", facility="Dock A", city="Joliet", state="IL", appt_start=None, appt_end=None, arrived_at=None, departed_at=None, eta_now=None) | kw


def load(**kw):
    return dict(ref="AB-1", carrier="T LLC", phone=None, pod=None, delivered_at=None, dest_state="TX") | kw


def test_times_are_the_stops_own():
    assert bm.at(NOW, "IL") == "Mon Dec 14, 2:00 PM CST" and bm.at(NOW, "CA") == "Mon Dec 14, 12:00 PM PST" and bm.at(h(6), "IL") == "Mon Dec 14, 8:00 AM CST"


def test_status():
    _, body = bm.text("status", load(), [stop(arrived_at=h(5), departed_at=h(3)), stop(kind="delivery", city="Dallas", state="TX", facility=None, eta_now=h(-20))], 2, "https://x.test/track/t", NOW)
    assert "Pickup - Dock A, Joliet, IL: arrived Mon Dec 14, 9:00 AM CST, left Mon Dec 14, 11:00 AM CST" in body
    assert "Delivery - Dallas, TX: ETA Tue Dec 15, 10:00 AM CST" in body and "https://x.test/track/t" in body


def test_late_only_when_late():
    s = stop(appt_start=h(-1), eta_now=h(-0.5))
    assert "isn't late" in bm.text("late", load(), [s], 2, None, NOW)
    assert "new ETA is Mon Dec 14, 5:00 PM CST" in bm.text("late", load(), [{**s, "eta_now": h(-3)}], 2, None, NOW)[1]
    assert "as soon as I have it" in bm.text("late", load(), [stop(appt_start=h(2))], 2, None, NOW)[1]
    assert isinstance(bm.text("late", load(), [stop(arrived_at=h(1), appt_start=h(2))], 2, None, NOW), str)


def test_detention_counts_from_the_appointment():
    early = stop(arrived_at=h(9), appt_start=h(5), departed_at=h(1.5))
    subject, body = bm.text("detention", load(), [early], 2, None, NOW)
    assert subject == "Load AB-1 - detention" and "Time there: 3 h 30 min, 1 h 30 min over the 2 free hours" in body and "arrived early" in body
    assert "started" in bm.text("detention", load(), [{**early, "departed_at": None}], 2, None, NOW)[0]
    assert isinstance(bm.text("detention", load(), [{**early, "departed_at": h(3.5)}], 2, None, NOW), str)


def test_answers_the_broker_but_not_a_stranger():
    mail = {"from_addr": "joe@broker.test", "subject": "Rate con AB-1", "message_id": "<1@broker.test>", "mailbox": "a"}
    ld = load(mail=mail, customer_email="ap@broker.test", verified_domains=[])
    assert bm.receiver(ld) == ("joe@broker.test", None)
    to, warning = bm.receiver({**ld, "mail": {**mail, "from_addr": "joe@br0ker-loads.test"}})
    assert to == "ap@broker.test" and "by phone" in warning
    assert bm.receiver({**ld, "mail": None}) == ("ap@broker.test", None)


def test_reply_headers():
    m = bm.message("me@x.test", "joe@broker.test", "S", "B", {"subject": "Rate con\r\nBcc: z@z.test", "message_id": "<1@b.test>"}, None)
    assert m["Subject"] == "Re: Rate con Bcc: z@z.test" and m["Bcc"] is None and m["In-Reply-To"] == "<1@b.test>"
    assert bm.message("a@x.test", None, "S", "B", {"subject": "RE: x", "message_id": "bad\nid"}, None)["In-Reply-To"] is None


@needs_db
def test_draft_is_saved_with_the_pod_and_noted_on_the_load(db, tmp_path, monkeypatch):  # noqa: F811
    saved = {}

    def keep(conn, make, mailbox=None):
        saved.update(m=make("office@t24.test"), mailbox=mailbox)
        return {"draft": True, "mailbox": "office@t24.test"}
    monkeypatch.setattr(bm, "to_drafts", keep)
    monkeypatch.setattr(db.c, "commit", lambda: None)
    cust = db.v("insert into customers (name, email) values ('T45 Broker', 'ap@t45.test') returning id")
    lid = db.load(db.t1, db.anna, 987_654, load_number="T45-1", customer_id=cust, delivered_at=NOW, dest_state="TX")
    assert "no signed POD" in bm.run(db.c, lid, "pod", False)["error"]
    f = tmp_path / "p.jpg"
    f.write_bytes(b"jpegdata")
    mail = db.v("""insert into email_messages (mailbox, message_id, from_addr, subject, body_text, status) values ('office@t24.test', '<9@t45.test>', 'joe@t45.test', 'Rate con T45-1', 'x', 'read') returning id""")
    for kind, email in (("pod", None), ("rate_con", mail)):
        db.c.execute("""insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id, email_id) values ('load', %s, 't', 'p.jpg', 'image/jpeg', 8, 'x', %s, %s, %s)""", (kind, str(f), lid, email))
    r = bm.run(db.c, lid, "pod", True)
    m = saved["m"]
    assert r["draft"] and r["reply"] and (m["To"], m["Subject"], m["In-Reply-To"]) == ("joe@t45.test", "Re: Rate con T45-1", "<9@t45.test>") and saved["mailbox"] == "office@t24.test"
    assert [a.get_content() for a in m.iter_attachments()] == [b"jpegdata"]
    assert "Anna" not in m.as_string() and "9876" not in m.get_body().get_content()
    assert "draft to the broker saved (pod)" in db.v("select body from load_events where load_id = %s and kind = 'note' order by id desc limit 1", lid)


def test_packet_uses_the_same_way_to_drafts():
    assert bm.to_drafts is billing.to_drafts
