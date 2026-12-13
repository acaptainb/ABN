"""Task 3: broker check, rate-con revisions, POD release, billing packet, email IDLE and rule L1. No network, nothing sent."""
import io
import json
import socket
import threading
import time
from datetime import date

import pytest

from ingest import billing, fmcsa, mailwatch, reader, revisions
from ingest.ai_client import Attachment
from ingest.rules import l1_lumper
from ingest.rules.base import RuleContext
from ingest.tests.test_db_0024 import db, pytestmark as needs_db  # noqa: F401 — fixture


class Conn:
    """The test's connection, but nothing is ever committed."""
    def __init__(self, c): self.c = c
    def execute(self, *a): return self.c.execute(*a)
    def commit(self): pass


# ───────────── FMCSA ─────────────
def answer(**c):
    return {"content": [{"carrier": {"legalName": "TEST BROKER INC", "dotNumber": 1, **c}}]}


def test_fmcsa_answers_are_judged_without_guessing():
    j = lambda a: fmcsa.judge(a)[0]  # noqa: E731
    assert j(answer(brokerAuthorityStatus="A", allowedToOperate="N")) == "active"
    assert j(answer(brokerAuthorityStatus="I", allowedToOperate="Y")) == "inactive"         # a carrier, but not a broker any more
    assert j(answer(brokerAuthorityStatus="A", outOfServiceDate="01/02/2026")) == "out_of_service"
    assert j(answer(allowToOperate="Y")) == "active" and j(answer(allowToOperate="N")) == "inactive"
    assert j(answer()) == "unknown"
    assert [j(a) for a in ({"content": []}, {"content": None}, {}, [])] == ["not_found"] * 4
    assert j({"content": {"carrier": {"legalName": "X", "brokerAuthorityStatus": "A"}}}) == "active"


def test_key_never_appears_in_messages(monkeypatch):
    def broken(*a, **k):
        raise OSError("https://x/?webKey=SECRETKEY")
    monkeypatch.setenv("FMCSA_WEBKEY", "SECRETKEY")
    monkeypatch.setattr(fmcsa.urllib.request, "urlopen", broken)
    assert "SECRETKEY" not in str(fmcsa.lookup("123456"))


def test_email_domains():
    assert fmcsa.same_company("mail.broker.com", "broker.com") and not fmcsa.same_company("broker-freight.com", "broker.com")
    assert not fmcsa.same_company("notbroker.com", "broker.com")
    r = fmcsa.check_broker(None, {"mc": None, "email": "ops@broker.test"}, "x@evil.test", None)
    assert r["domain_match"] is False and r["level"] == "amber" and "evil.test" in r["reason"]
    assert fmcsa.check_broker(None, {}, None, None) is None


def test_broker_check_caches_and_spots_a_wrong_sender(db, monkeypatch):  # noqa: F811
    calls = []
    monkeypatch.setattr(fmcsa, "lookup", lambda mc: calls.append(mc) or ("active", "Broker authority is active", "T25 BROKER"))
    cid = db.v("insert into customers (name, mc, email) values ('T25 Broker', 'MC 0900123', 'pay@t25broker.test') returning id")
    good = fmcsa.check_broker(db.c, {"mc": "MC-900123"}, "ops@mail.t25broker.test", cid)
    assert good["level"] == "ok" and good["domain_match"] is True and good["status"] == "active"
    bad = fmcsa.check_broker(db.c, {"mc": "900123"}, "ops@t25-broker.test", cid)
    assert bad["level"] == "amber" and bad["domain_match"] is False and calls == ["900123"]      # second answer from the cache
    other = fmcsa.check_broker(db.c, {"mc": "777"}, "ops@t25broker.test", cid)
    assert other["level"] == "amber" and "isn't the one saved" in other["reason"]
    assert db.v("select fmcsa_status from customers where id = %s", cid) == "active" and calls[-1] == "777"


# ───────────── revisions ─────────────
def paper(**x):
    stop = lambda **s: {"facility": None, "address": None, "zip": None, "appt_start": None, "appt_end": None, "notes": None, **s}  # noqa: E731
    return {"doc_kind": "rate_confirmation", "summary": "", "broker": {"name": None, "mc": None, "email": None, "phone": None}, "load_number": "T25-REV", "reference_numbers": None,
            "rate_total": 2450.0, "line_items": [], "equipment": "Reefer", "commodity": "Frozen poultry", "weight_lbs": 41250, "loaded_miles": None,
            "reefer": {"temp_f": -10, "mode": "continuous", "precool_required": None}, "seal_number": None, "lumper": {}, "pod": {},
            "stops": [stop(kind="pickup", city="Newark", state="NJ", appt_start="2031-03-10T08:00"), stop(kind="delivery", city="Dallas", state="TX", appt_start="2031-03-12T06:30")],
            "payments": [], "evidence": [], "uncertain": [], **x}


def rev_load(db):  # noqa: F811
    load = db.load(db.t1, db.anna, 245_000, load_number="T25-REV", trip_id="T25-REV", dispatch_status="dispatched", equipment="Reefer", commodity="Frozen Poultry", weight_lbs=41250,
                   reefer_temp_f=-10, reefer_mode="continuous")
    ids = [db.v("insert into load_stops (load_id, seq, kind, city, state, appt_start, lat, lon) values (%s,%s,%s,%s,%s,%s,40,-80) returning id", load, i, k, c, s, a)
           for i, k, c, s, a in ((1, "pickup", "Newark", "NJ", "2031-03-10 08:00 America/New_York"), (2, "delivery", "Dallas", "TX", "2031-03-12 06:30 America/Chicago"))]
    return load, ids


def test_compare_uses_the_facilitys_own_time(db):  # noqa: F811
    load, (pu, de) = rev_load(db)
    saved = revisions.saved(db.c, load)
    assert revisions.compare(*saved, paper()) == []                              # same paper again: nothing to approve
    x = paper(rate_total=2300.0, reefer={"temp_f": 10, "mode": None})
    x["stops"][0]["appt_start"] = "2031-03-10T09:00"
    rows = {r["key"]: r for r in revisions.compare(*saved, x)}
    assert set(rows) == {"revenue_cents", "reefer_temp_f", f"stop:{pu}:appt_start"}
    assert (rows["revenue_cents"]["old"], rows["revenue_cents"]["new"]) == ("$2,450.00", "$2,300.00")
    assert (rows["reefer_temp_f"]["old"], rows["reefer_temp_f"]["new"]) == ("-10°F", "10°F")
    assert rows[f"stop:{pu}:appt_start"]["new"] == "Mar 10, 09:00 EDT"
    added = revisions.compare(*saved, paper(stops=paper()["stops"] + paper()["stops"][1:]))
    assert [r["key"] for r in added] == [None] and added[0]["field"] == "Stops"
    assert revisions.compare(*saved, paper(stops=[], rate_total=None, commodity=None)) == []     # left out ≠ changed


def read(db, monkeypatch, x, sender="ops@x.test"):  # noqa: F811
    monkeypatch.setattr(reader, "structured", lambda *a: (x, "fixture", "fixture"))
    i = reader.read_into_inbox(db.c, source="email", attachments=[Attachment("a.txt", "text/plain", b"", text="x")], email_id=None, document_id=None, sender=sender)
    return db.q("select * from ai_inbox where id = %s", i)[0]


def test_second_rate_con_becomes_a_revision_and_only_accepted_rows_apply(db, monkeypatch):  # noqa: F811
    monkeypatch.delenv("FMCSA_WEBKEY", raising=False)
    load, (pu, _) = rev_load(db)
    x = paper(rate_total=2300.0)
    x["stops"][0]["appt_start"] = "2031-03-11T09:00"
    it = read(db, monkeypatch, x)
    assert it["proposal_type"] == "load_revision" and len(it["diff_json"]) == 2 and it["fmcsa_check"]["status"] is None
    assert it["suggestions"]["stops_central"][0]["appt_start"] == "2031-03-11T08:00"
    c = Conn(db.c)
    assert "Not part" in revisions.apply(c, it["id"], ["dispatch_status"])["error"]
    r = revisions.apply(c, it["id"], [f"stop:{pu}:appt_start"])
    assert r["applied"] == [f"stop:{pu}:appt_start"] and r["skipped"] == ["revenue_cents"]
    row = db.q("select revenue_cents, pu_date from loads where id = %s", load)[0]
    assert row == {"revenue_cents": 245_000, "pu_date": date(2031, 3, 11)}
    assert revisions.apply(c, it["id"])["error"] == "Already handled"
    assert db.v("select count(*) from load_events where load_id = %s and body like 'Revised rate%%'", load) == 1


def test_revision_is_refused_when_the_load_changed_or_is_invoiced(db, monkeypatch):  # noqa: F811
    load, _ = rev_load(db)
    it = read(db, monkeypatch, paper(rate_total=2300.0))
    db.c.execute("update loads set revenue_cents = 250000 where id = %s", (load,))
    assert "changed after" in revisions.apply(Conn(db.c), it["id"])["error"]
    it = read(db, monkeypatch, paper(rate_total=2300.0))
    invoice(db, load)
    assert "already on invoice" in revisions.apply(Conn(db.c), it["id"])["error"]
    assert read(db, monkeypatch, paper(rate_total=2500.0))["proposal_type"] is None       # same as saved


def test_same_number_from_another_broker_is_not_a_revision(db, monkeypatch):  # noqa: F811
    load, _ = rev_load(db)
    a, b = (db.v("insert into customers (name) values (%s) returning id", n) for n in ("T25 Alpha Freight", "T25 Zulu Logistics"))
    db.c.execute("update loads set customer_id = %s where id = %s", (a, load))
    it = read(db, monkeypatch, paper(rate_total=1.0, broker={"name": "T25 Zulu Logistics", "mc": None, "email": None, "phone": None}))
    assert it["suggestions"]["customer_id"] == b and it["proposal_type"] is None
    assert any("another broker" in (c["detail"] or "") and not c["ok"] for c in it["checks"])


# ───────────── POD release ─────────────
@pytest.mark.parametrize("pod,released", [({"signed": True, "problems": None}, True), ({"signed": True, "problems": "2 cases short"}, False), ({"signed": None}, False)])
def test_approving_a_signed_clean_pod_releases_the_hold(db, pod, released):  # noqa: F811
    load = db.load(db.t1, db.anna, 100_000, pod_hold_pay=True)
    i = db.v("insert into ai_inbox (source, kind, doc_kind, title, extracted) values ('telegram','document','pod','t',%s::jsonb) returning id", json.dumps({"pod": pod}))
    assert db.v("select pod_verified from loads where id = %s", load) is False
    db.c.execute("update ai_inbox set status = 'approved', result_load_id = %s where id = %s", (load, i))
    assert db.v("select pod_verified from loads where id = %s", load) is released


# ───────────── billing packet ─────────────
def invoice(db, load, expense=None, email="pay@t25.test"):  # noqa: F811
    cust = db.v("insert into customers (name, email) values ('T25 Payer & Sons <x>', %s) on conflict (org_id, name) do update set email = excluded.email returning id", email)
    inv = db.v("insert into invoices (entity_id, customer_id, invoice_number, due_date) values (%s,%s,%s,'2031-04-10') returning id", db.ent, cust, f"T25-{load}")
    db.c.execute("insert into invoice_lines (invoice_id, load_id, description, amount_cents) values (%s,%s,'Linehaul T25',245000)", (inv, load))
    if expense:
        db.c.execute("insert into invoice_lines (invoice_id, load_id, load_expense_id, description, amount_cents) values (%s,%s,%s,'Lumper',18500)", (inv, load, expense))
    return inv


def doc(db, load, kind, path, mime="application/pdf"):  # noqa: F811
    return db.v("insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id) values ('load',%s,'t',%s,%s,1,'x',%s,%s) returning id",
                kind, path.name, mime, str(path), load)


def test_packet_has_everything_in_order_and_says_what_is_missing(db, tmp_path):  # noqa: F811
    import random
    from pypdf import PdfReader
    from ingest import bench_ocr as b
    papers = {d["kind"]: d for d in b._docs()}
    load, _ = rev_load(db)
    exp = db.v("insert into load_expenses (load_id, kind, amount_cents, billable) values (%s,'lumper',18500,true) returning id", load)
    inv = invoice(db, load, exp)
    files = {}
    for name, kind, cond in (("old_rate.pdf", "remittance", "digital"), ("rate.pdf", "rate_confirmation", "digital"), ("pod.jpg", "bol", "photo")):
        files[name] = tmp_path / name
        files[name].write_bytes(b.make(papers[kind], cond, random.Random(1))[0])
    doc(db, load, "pod", files["pod.jpg"], "image/jpeg")
    doc(db, load, "rate_con", files["old_rate.pdf"])
    doc(db, load, "rate_con", files["rate.pdf"])
    p = billing.build(db.c, inv)
    pages = [x.extract_text() for x in PdfReader(io.BytesIO(p["pdf"])).pages]
    assert len(pages) == 3 and "INVOICE" in pages[0] and "$2,635.00" in pages[0] and "T25 Payer & Sons <x>" in pages[0]
    assert "RATE CONFIRMATION" in pages[1] and "REMITTANCE" not in "".join(pages)          # only the newest rate con
    assert p["missing"] == ["lumper receipt for load T25-REV"]
    (tmp_path / "bad.pdf").write_bytes(b"nope")
    doc(db, load, "lumper", tmp_path / "bad.pdf")
    assert "couldn't be opened" in billing.build(db.c, inv)["missing"][0]


def test_draft_goes_to_the_drafts_folder_and_is_not_sent(db):  # noqa: F811
    load, _ = rev_load(db)
    p = billing.build(db.c, invoice(db, load))

    class Imap:
        def list(self): return "OK", [rb'(\HasNoChildren) "/" "INBOX"', rb'(\HasNoChildren \Drafts) "/" "[Gmail]/Borradores"']
        def append(self, *a):
            self.got = a
            return "OK", []
    box = Imap()
    billing.save_draft(box, billing.message("office@abn.test", p))
    folder, flags, _, raw = box.got
    assert folder == '"[Gmail]/Borradores"' and flags == r"(\Draft)"
    import email
    import email.policy
    m = email.message_from_bytes(raw, policy=email.policy.default)
    assert m["To"] == "pay@t25.test" and "T25-REV" in m["Subject"] and [a.get_content_type() for a in m.iter_attachments()] == ["application/pdf"]
    assert "smtplib" not in open(billing.__file__).read()


def test_mc_number_is_written_once():
    assert [billing.mc(x) for x in ("123", "MC-123", "mc# 123", "MC123")] == ["MC 123"] * 4


# ───────────── L1 ─────────────
def test_lumper_watch(db):  # noqa: F811
    def case(n, recorded=True, receipt=False, billed=False):
        load = db.load(db.t1, db.anna, 100_000 + n, del_date=date(2025, 3, 10), pu_date=date(2025, 3, 9), load_number=f"T25-L{n}")
        db.c.execute("update loads set delivered_at = '2025-03-10 12:00Z' where id = %s", (load,))
        e = db.v("insert into load_expenses (load_id, kind, amount_cents, billable, created_at) values (%s,'lumper',18500,true,'2025-03-10 12:00Z') returning id", load) if recorded else None
        if receipt:
            db.c.execute("""insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id, created_at)
                            values ('load','lumper','t','l.jpg','image/jpeg',1,'x','/x',%s,'2025-03-10 12:00Z')""", (load,))
        if billed:
            invoice(db, load, e)
    case(1)
    case(2, receipt=True)
    case(3, receipt=True, billed=True)
    case(4, recorded=False, receipt=True)
    ctx = RuleContext(db.c, date(2025, 3, 1), date(2025, 3, 31))
    got = {a.title.split(":")[0]: a.title for a in l1_lumper.detect(l1_lumper.load(ctx, {}), {}) if "T25-L" in a.title}
    assert set(got) == {"Load T25-L1", "Load T25-L2", "Load T25-L4"}
    assert "no receipt and not on an invoice" in got["Load T25-L1"] and got["Load T25-L2"].endswith("— not on an invoice") and "no lumper cost" in got["Load T25-L4"]
    assert db.v("select enabled from alert_rule_settings where rule_code = 'L1'") is True


# ───────────── IDLE ─────────────
class MailServer(threading.Thread):
    """Just enough IMAP for one client."""
    def __init__(self, idle=True, mail_after=0.2):
        super().__init__(daemon=True)
        self.sock = socket.create_server(("127.0.0.1", 0))
        self.port, self.idle, self.mail_after = self.sock.getsockname()[1], idle, mail_after

    def run(self):
        c, _ = self.sock.accept()
        f = c.makefile("rb")
        c.sendall(b"* OK ready\r\n")
        for line in f:
            tag, cmd = line.split()[:2]
            if cmd == b"IDLE":
                if not self.idle:
                    c.sendall(tag + b" BAD unknown\r\n")
                    continue
                c.sendall(b"+ idling\r\n* OK still here\r\n")
                if self.mail_after is not None:
                    time.sleep(self.mail_after)
                    c.sendall(b"* 4 EXISTS\r\n")
                continue
            extra = b"* CAPABILITY IMAP4REV1 IDLE\r\n" if cmd == b"CAPABILITY" else b"* 3 EXISTS\r\n" if cmd in (b"SELECT", b"EXAMINE") else b""
            c.sendall(extra + tag + b" OK done\r\n")


def watcher(server, renew=5.0):
    import imaplib
    server.start()
    box = {"id": 1, "address": "a", "imap_host": "h", "password": "p"}
    return mailwatch.Watcher(lambda: [box], lambda m: None, lambda host: imaplib.IMAP4("127.0.0.1", server.port, timeout=5), renew), box


def test_new_mail_rings_within_a_second():
    w, box = watcher(MailServer())
    t0 = time.monotonic()
    assert w.once(box) is True and time.monotonic() - t0 < 2 and w.listening == set()


def test_quiet_mailbox_is_renewed_and_missing_idle_is_reported():
    w, box = watcher(MailServer(mail_after=None), renew=0.3)
    assert w.once(box) is False
    w, box = watcher(MailServer(idle=False))
    with pytest.raises(RuntimeError, match="IDLE"):
        w.once(box)
