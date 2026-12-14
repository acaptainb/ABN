"""Task A3: document expiry extraction and AI operational proposals (invoice_draft + detention_charge)."""
from datetime import date, datetime, timedelta, timezone

from ingest import mail, proposals, reader
from ingest.tests.test_db_0024 import db, pytestmark as needs_db  # noqa: F401


class Conn:
    """Keep test transactions uncommitted so Fleet(c) rolls back cleanly."""
    def __init__(self, c): self.c = c
    def execute(self, *a): return self.c.execute(*a)
    def commit(self): pass
    def rollback(self): self.c.rollback()


def test_expiry_date_extraction_and_compliance_checks():
    assert reader.extract_expiry_date({"expires_on": "2027-09-30"}, "") == "2027-09-30"
    assert reader.extract_expiry_date({}, "CERTIFICATE OF LIABILITY INSURANCE\nPolicy Expiration: 04/15/2027") == "2027-04-15"
    assert reader.extract_expiry_date({}, "No dates printed here") is None


@needs_db
def test_read_document_sets_expiry_without_overwriting_existing(db, tmp_path, monkeypatch):  # noqa: F811
    p1 = tmp_path / "ins.txt"
    p1.write_text("CARGO INSURANCE CERTIFICATE\nValid Thru: 11/30/2027")
    d1 = db.v(
        "insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, text_content) "
        "values ('company', 'other', 'Cargo cert', 'ins.txt', 'text/plain', 40, 'abc', %s, %s) returning id",
        str(p1),
        p1.read_text(),
    )
    # Document with manually-entered expiry that must be preserved
    d2 = db.v(
        "insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, text_content, expires_on) "
        "values ('truck', 'other', 'Cab card', 'ins.txt', 'text/plain', 40, 'def', %s, %s, '2029-01-01') returning id",
        str(p1),
        p1.read_text(),
    )

    def fake_struct(system, prompt, schema, attachments):
        return (
            {
                "doc_kind": "insurance",
                "summary": "Cargo insurance certificate",
                "expires_on": "2027-11-30",
                "broker": {"name": None, "mc": None, "email": None, "phone": None},
                "load_number": None,
                "reference_numbers": None,
                "rate_total": None,
                "line_items": [],
                "equipment": None,
                "commodity": None,
                "weight_lbs": None,
                "loaded_miles": None,
                "reefer": {"temp_f": None, "mode": None, "precool_required": None},
                "seal_number": None,
                "lumper": {"amount": None, "receipt_number": None, "paid_by": None},
                "pod": {"signed": None, "signed_by": None, "signed_on": None, "pieces_received": None, "problems": None},
                "stops": [],
                "payments": [],
                "evidence": [],
                "uncertain": [],
            },
            "fixture",
            "test",
        )

    monkeypatch.setattr(reader, "structured", fake_struct)
    res1 = mail.read_document(Conn(db.c), d1)
    assert res1["inbox_item"]
    row1 = db.q("select doc_type, expires_on from documents where id = %s", d1)[0]
    assert row1["doc_type"] == "insurance" and row1["expires_on"] == date(2027, 11, 30)

    mail.read_document(Conn(db.c), d2)
    row2 = db.q("select expires_on from documents where id = %s", d2)[0]
    assert row2["expires_on"] == date(2029, 1, 1)


@needs_db
def test_proposals_create_invoice_draft_and_detention_without_duplicates(db):  # noqa: F811
    cust = db.v("insert into customers (name, kind, payment_terms_days) values ('T36 Broker', 'broker', 15) returning id")
    ready_load = db.load(
        db.t1,
        db.anna,
        240_000,
        load_number="T36-INV-1",
        trip_id="T36-INV-1",
        customer_id=cust,
        dispatch_status="delivered",
        pod_verified=True,
        origin_city="Chicago",
        origin_state="IL",
        dest_city="Dallas",
        dest_state="TX",
    )
    unverified_load = db.load(
        db.t2,
        db.bob,
        180_000,
        load_number="T36-NO-POD",
        trip_id="T36-NO-POD",
        customer_id=cust,
        dispatch_status="delivered",
        pod_verified=False,
    )
    db.c.execute(
        "insert into load_expenses (load_id, kind, amount_cents, paid_by, billable, note) values (%s, 'lumper', 12500, 'company', true, 'Dock #4')",
        (ready_load,),
    )

    arr = datetime(2031, 3, 12, 8, 0, tzinfo=timezone.utc)
    dep_long = arr + timedelta(hours=4, minutes=30)
    dep_short = arr + timedelta(hours=1, minutes=45)
    stop_det = db.v(
        "insert into load_stops (load_id, seq, kind, facility, city, state, arrived_at, departed_at) "
        "values (%s, 1, 'delivery', 'Cold Storage', 'Dallas', 'TX', %s, %s) returning id",
        ready_load,
        arr,
        dep_long,
    )
    stop_short = db.v(
        "insert into load_stops (load_id, seq, kind, facility, city, state, arrived_at, departed_at) "
        "values (%s, 1, 'delivery', 'Fast Dock', 'Austin', 'TX', %s, %s) returning id",
        unverified_load,
        arr,
        dep_short,
    )
    assert stop_det and stop_short

    first = proposals.run(Conn(db.c), limit=50)
    assert first["invoice_drafts"] >= 1
    assert first["detention_claims"] >= 1

    inv_prop = db.q(
        "select kind, source, proposal_type, suggestions from ai_inbox where proposal_type = 'invoice_draft' and (suggestions->>'load_id')::bigint = %s",
        ready_load,
    )
    assert len(inv_prop) == 1
    sg_i = inv_prop[0]["suggestions"]
    assert inv_prop[0]["kind"] == "proposal" and inv_prop[0]["source"] == "system"
    assert sg_i["rate_cents"] == 240_000 and sg_i["total_cents"] == 252_500 and sg_i["payment_terms_days"] == 15
    assert not db.q(
        "select 1 from ai_inbox where proposal_type = 'invoice_draft' and (suggestions->>'load_id')::bigint = %s",
        unverified_load,
    )

    det_prop = db.q(
        "select proposal_type, suggestions from ai_inbox where proposal_type = 'detention_charge' and (suggestions->>'stop_id')::bigint = %s",
        stop_det,
    )
    assert len(det_prop) == 1
    sg_d = det_prop[0]["suggestions"]
    assert sg_d["billable_hours"] == 2.5 and sg_d["suggested_cents"] == 12500
    assert not db.q(
        "select 1 from ai_inbox where proposal_type = 'detention_charge' and (suggestions->>'stop_id')::bigint = %s",
        stop_short,
    )

    # Idempotent: running again does not duplicate existing open proposals for ready_load/stop_det
    proposals.run(Conn(db.c), limit=50)
    assert (
        len(
            db.q(
                "select id from ai_inbox where proposal_type = 'invoice_draft' and (suggestions->>'load_id')::bigint = %s",
                ready_load,
            )
        )
        == 1
    )
    assert (
        len(
            db.q(
                "select id from ai_inbox where proposal_type = 'detention_charge' and (suggestions->>'stop_id')::bigint = %s",
                stop_det,
            )
        )
        == 1
    )


def _open(db, kind, load):  # noqa: F811
    return db.q("select id, status, checks, suggestions from ai_inbox where proposal_type = %s and (suggestions->>'load_id')::bigint = %s order by id", kind, load)


@needs_db
def test_rejected_stays_rejected_and_changes_are_followed(db):  # noqa: F811
    cust = db.v("insert into customers (name) values ('T36 B') returning id")
    load = db.load(db.t1, db.anna, 100_000, trip_id="T36-R", customer_id=cust, pod_verified=True)
    proposals.run(Conn(db.c))
    assert _open(db, "invoice_draft", load)[0]["suggestions"]["rate_cents"] == 100_000
    db.c.execute("update loads set revenue_cents = 110000 where id = %s", (load,))               # the rate was corrected before anyone approved
    proposals.run(Conn(db.c))
    now = _open(db, "invoice_draft", load)
    assert [(x["status"], x["suggestions"]["rate_cents"]) for x in now] == [("rejected", 100_000), ("new", 110_000)]
    db.c.execute("update ai_inbox set status = 'rejected' where id = %s", (now[1]["id"],))
    proposals.run(Conn(db.c))
    assert [x["status"] for x in _open(db, "invoice_draft", load)] == ["rejected", "rejected"]


@needs_db
def test_detention_starts_at_the_appointment_and_skips_history(db):  # noqa: F811
    def stop(trip, arrived, appt, left):
        load = db.load(db.t1, db.anna, 100_000, trip_id=trip, status="in_transit")
        db.c.execute("insert into load_stops (load_id, seq, kind, city, state, arrived_at, appt_start, appt_end, departed_at) values (%s, 1, 'pickup', 'Joliet', 'IL', %s, %s, %s, %s)",
                     (load, arrived, appt, appt, left))
        return load
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    h = lambda n: now - timedelta(hours=n)  # noqa: E731
    early = stop("T36-E", h(12), h(8), h(6.5))            # came 4 h early, loaded 1.5 h after the appointment
    waited = stop("T36-W", h(12), h(8), h(4))             # 4 h after the appointment, 2 free
    late = stop("T36-L", h(7), h(8), h(3))                # came late, then waited 4 h
    old = stop("T36-O", h(1000), h(1000), h(990))
    proposals.run(Conn(db.c), limit=500)
    assert _open(db, "detention_charge", early) == [] == _open(db, "detention_charge", old)
    assert _open(db, "detention_charge", waited)[0]["suggestions"]["billable_hours"] == 2
    assert [c["ok"] for c in _open(db, "detention_charge", late)[0]["checks"] if c["name"] == "Arrived on time"] == [False]
