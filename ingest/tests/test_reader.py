"""Checks on AI proposals (no AI involved) and email parsing."""
from email.message import EmailMessage

from ingest.mail import _attachments, _body_text
from ingest.reader import run_checks, title_for, inbox_kind


class FakeConn:
    """Answers the lookups run_checks makes: no existing loads, one known customer by MC."""
    def __init__(self, customers=None, loads=None):
        self.customers, self.loads = customers or {}, loads or {}

    def execute(self, sql, params=()):
        class R:
            def __init__(self, row): self.row = row
            def fetchone(self): return self.row
            def fetchall(self): return self.row
        if "from loads" in sql:
            return R(self.loads.get(params[0]))
        if "from customers" in sql:
            return R([{"mc": None, **c} for c in self.customers.values()])
        return R(None)


RATE_CON = {
    "doc_kind": "rate_confirmation", "summary": "x",
    "broker": {"name": "Test Broker Inc", "mc": "MC 123456", "email": None, "phone": None},
    "load_number": "TB-55012", "reference_numbers": "PO 991", "rate_total": 2450.0,
    "line_items": [{"description": "Linehaul", "amount": 2200.0}, {"description": "Fuel surcharge", "amount": 250.0}],
    "equipment": "Reefer", "reefer": {"temp_f": 34, "mode": "continuous", "precool_required": None}, "commodity": "Produce", "weight_lbs": 40000, "loaded_miles": 780,
    "stops": [
        {"kind": "pickup", "facility": "A", "address": None, "city": "Joliet", "state": "IL", "zip": None, "appt_start": "2026-12-14T08:00", "appt_end": None, "notes": None},
        {"kind": "delivery", "facility": "B", "address": None, "city": "Dallas", "state": "TX", "zip": None, "appt_start": "2026-12-15T14:00", "appt_end": None, "notes": None},
    ],
    "payments": [],
    "evidence": [{"field": "load_number", "quote": "Load # TB-55012"}, {"field": "rate_total", "quote": "Total: $2,450.00"}],
    "uncertain": [],
}
DOC = "RATE CONFIRMATION Load # TB-55012 Pickup Joliet, IL 12/14 08:00 Deliver Dallas, TX Reefer 34 F Total: $2,450.00 Linehaul 2,200.00 FSC 250.00"


def names(checks):
    return {c["name"]: c["ok"] for c in checks}


def test_good_rate_con_passes_everything():
    checks, sugg = run_checks(RATE_CON, DOC, FakeConn(customers={1: {"id": 7, "name": "Test Broker Inc"}}))
    assert all(c["ok"] for c in checks), checks
    assert sugg["customer_id"] == 7


def test_invented_quote_is_caught():
    bad = {**RATE_CON, "evidence": [{"field": "rate_total", "quote": "Total: $3,100.00"}]}
    assert names(run_checks(bad, DOC, FakeConn())[0])["Quotes found in the document"] is False


def test_line_items_must_add_up_and_states_must_be_real():
    bad = {**RATE_CON, "rate_total": 2500.0, "stops": [dict(RATE_CON["stops"][0], state="XX"), RATE_CON["stops"][1]]}
    n = names(run_checks(bad, DOC, FakeConn())[0])
    assert n["Line items add up to the total"] is False
    assert n["Stop states are valid"] is False


def test_duplicate_load_and_time_order():
    swapped = {**RATE_CON, "stops": list(reversed(RATE_CON["stops"]))}
    checks, sugg = run_checks(swapped, DOC, FakeConn(loads={"TB-55012": {"id": 3}}))
    n = names(checks)
    assert n["Load number is new"] is False and sugg["existing_load_id"] == 3
    assert n["Stops are in time order"] is False


def test_title_and_kind():
    assert inbox_kind(RATE_CON) == "load_draft"
    assert "Joliet, IL → Dallas, TX" in title_for(RATE_CON)


def test_email_parsing():
    m = EmailMessage()
    m["From"] = "Ops <ops@broker.test>"
    m["Subject"] = "Rate con TB-55012"
    m.set_content("Please see attached rate confirmation.")
    m.add_attachment(b"%PDF-1.4 test", maintype="application", subtype="pdf", filename="ratecon.pdf")
    m.add_attachment(b"zip", maintype="application", subtype="zip", filename="junk.zip")
    assert "attached rate confirmation" in _body_text(m)
    atts = _attachments(m)
    assert [a.name for a in atts] == ["ratecon.pdf"]
