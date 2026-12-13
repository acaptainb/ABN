"""AI document reader: rate confirmations, load tenders, BOL/POD, remittances → AI inbox items.

The AI only proposes. Code then checks every proposal (quotes really in the document, totals add up,
stops are real, load number not a duplicate, broker matched) and a person approves it in the AI inbox.
"""
from __future__ import annotations

import json
import re
from datetime import date, datetime

from .ai_client import Attachment, structured
from .timezones import CENTRAL

NULLABLE = lambda t: {"anyOf": [{"type": t}, {"type": "null"}]}  # noqa: E731

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["doc_kind", "summary", "expires_on", "broker", "load_number", "reference_numbers", "rate_total", "line_items",
                 "equipment", "commodity", "weight_lbs", "loaded_miles", "reefer", "seal_number", "lumper", "pod", "stops", "payments", "evidence", "uncertain"],
    "properties": {
        "doc_kind": {"type": "string", "enum": ["rate_confirmation", "load_tender", "bol", "pod", "invoice", "remittance",
                                                 "lumper_receipt", "fuel_receipt", "insurance", "registration", "license",
                                                 "medical_card", "permit", "other"]},
        "summary": {"type": "string"},
        "expires_on": NULLABLE("string"),
        "broker": {"type": "object", "additionalProperties": False, "required": ["name", "mc", "email", "phone"],
                   "properties": {"name": NULLABLE("string"), "mc": NULLABLE("string"), "email": NULLABLE("string"), "phone": NULLABLE("string")}},
        "load_number": NULLABLE("string"),
        "reference_numbers": NULLABLE("string"),
        "rate_total": NULLABLE("number"),
        "line_items": {"type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["description", "amount"],
                                                  "properties": {"description": {"type": "string"}, "amount": {"type": "number"}}}},
        "equipment": NULLABLE("string"),
        "commodity": NULLABLE("string"),
        "weight_lbs": NULLABLE("number"),
        "loaded_miles": NULLABLE("number"),
        "reefer": {"type": "object", "additionalProperties": False, "required": ["temp_f", "mode", "precool_required"],
                   "properties": {"temp_f": NULLABLE("number"), "mode": {"anyOf": [{"type": "string", "enum": ["continuous", "cycle"]}, {"type": "null"}]},
                                  "precool_required": NULLABLE("boolean")}},
        "seal_number": NULLABLE("string"),
        "lumper": {"type": "object", "additionalProperties": False, "required": ["amount", "receipt_number", "paid_by"],
                   "properties": {"amount": NULLABLE("number"), "receipt_number": NULLABLE("string"), "paid_by": NULLABLE("string")}},
        "pod": {"type": "object", "additionalProperties": False, "required": ["signed", "signed_by", "signed_on", "pieces_received", "problems"],
                "properties": {"signed": NULLABLE("boolean"), "signed_by": NULLABLE("string"), "signed_on": NULLABLE("string"),
                               "pieces_received": NULLABLE("number"), "problems": NULLABLE("string")}},
        "stops": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                  "required": ["kind", "facility", "address", "city", "state", "zip", "appt_start", "appt_end", "notes"],
                  "properties": {"kind": {"type": "string", "enum": ["pickup", "delivery", "stop"]}, "facility": NULLABLE("string"),
                                 "address": NULLABLE("string"), "city": NULLABLE("string"), "state": NULLABLE("string"), "zip": NULLABLE("string"),
                                 "appt_start": NULLABLE("string"), "appt_end": NULLABLE("string"), "notes": NULLABLE("string")}}},
        "payments": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                     "required": ["invoice_number", "load_number", "amount", "paid_on"],
                     "properties": {"invoice_number": NULLABLE("string"), "load_number": NULLABLE("string"),
                                    "amount": {"type": "number"}, "paid_on": NULLABLE("string")}}},
        "evidence": {"type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["field", "quote"],
                     "properties": {"field": {"type": "string"}, "quote": {"type": "string"}}}},
        "uncertain": {"type": "array", "items": {"type": "string"}},
    },
}

SYSTEM = """You read trucking documents for a carrier and copy facts into a fixed form. You never guess.
Rules:
- Copy values exactly as written. If something isn't in the document, use null — never fill it from general knowledge.
- Appointment times: "YYYY-MM-DDTHH:MM" in the facility's local time as written; date only → "YYYY-MM-DDT00:00"; missing → null.
- expires_on: "YYYY-MM-DD" expiration/valid-until date on insurance certificates, registrations, licenses, medical cards or permits; null if none or unclear.
- Money in dollars as plain numbers (2450.00). rate_total is the total the carrier is paid; line_items lists linehaul, fuel surcharge, detention etc. if shown.
- State as a 2-letter code.
- evidence: for load_number, rate_total, every stop city and every appointment, add {"field", "quote"} where quote is the shortest exact text copied character-for-character from the document that shows it.
- reefer: temp_f is the set temperature in °F as written (-10 stays -10; convert only if the document says °C). mode: "continuous" or "cycle"/"start-stop" → "cycle". All null for dry freight.
- lumper: only for a lumper/unloading receipt, or an amount the document says was paid for unloading.
- pod: for a BOL/POD. signed is true only if you can see a receiver's signature or the text says it was signed; if you can't tell, null. problems: shortages, damage, refusals or seal issues exactly as written, else null.
- uncertain: list anything unreadable, conflicting or ambiguous.
- payments: only for remittance/payment advice documents — one entry per invoice or load paid."""

PROMPT = "Read the attached document(s) and fill in the form."

US_STATES = set("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC "
                "AB BC MB NB NL NS ON PE QC SK".split())


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9.$]", "", s.lower())


EXPIRY_RE = re.compile(
    r"(?:expir(?:es|ation)?(?:\s+date)?|exp\.?\s*date|valid\s*(?:thru|until)|policy\s+exp(?:iration)?)\s*[:#-]?\s*"
    r"(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})",
    re.I,
)
COMPLIANCE_KINDS = {"insurance", "registration", "license", "medical_card", "permit"}


def _parse_iso_date(raw: str | None) -> str | None:
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip()[:10]
    try:
        return date.fromisoformat(s).isoformat()
    except ValueError:
        pass
    m = re.fullmatch(r"(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})", raw.strip())
    if not m:
        return None
    mo, dy, yr = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if yr < 100:
        yr += 2000
    try:
        return date(yr, mo, dy).isoformat()
    except ValueError:
        return None


def extract_expiry_date(x: dict, doc_text: str) -> str | None:
    if d := _parse_iso_date(x.get("expires_on")):
        return d
    if doc_text:
        m = EXPIRY_RE.search(doc_text)
        if m:
            return _parse_iso_date(m.group(1))
    return None


def run_checks(x: dict, doc_text: str, conn) -> tuple[list[dict], dict]:
    """Deterministic checks on the AI's proposal + matches against existing records."""
    checks: list[dict] = []
    sugg: dict = {}
    add = lambda name, ok, detail="": checks.append({"name": name, "ok": bool(ok), "detail": detail})  # noqa: E731
    text = _norm(doc_text)

    # 1. every quote really appears in the document
    if text:
        missing = [e["field"] for e in x.get("evidence", []) if e.get("quote") and _norm(e["quote"]) not in text]
        add("Quotes found in the document", not missing, ("not found for: " + ", ".join(missing)) if missing else f"{len(x.get('evidence', []))} quotes checked")
    else:
        add("Quotes found in the document", True, "scanned/photo — compare by eye with the preview")

    kind = x.get("doc_kind")
    if kind in ("rate_confirmation", "load_tender"):
        rate = x.get("rate_total")
        add("Rate found", rate is not None and rate > 0, f"${rate:,.2f}" if rate else "no total rate")
        items = x.get("line_items") or []
        if rate is not None and items:
            s = round(sum(i["amount"] for i in items), 2)
            add("Line items add up to the total", abs(s - rate) < 0.015, f"items ${s:,.2f} vs total ${rate:,.2f}")
        if rate and text:
            shown = any(_norm(f) in text for f in (f"{rate:,.2f}", f"{rate:.2f}", f"{rate:,.0f}", f"{rate:.0f}"))
            add("Total rate appears in the document", shown, "" if shown else "the total isn't printed as such — check it")
        stops = x.get("stops") or []
        has_pu = any(s["kind"] == "pickup" for s in stops)
        has_del = any(s["kind"] == "delivery" for s in stops)
        add("Has a pickup and a delivery", has_pu and has_del, f"{len(stops)} stops")
        bad_state = [s.get("state") for s in stops if (s.get("state") or "").upper() not in US_STATES]
        add("Stop states are valid", not bad_state, ", ".join(map(str, bad_state)))
        times = []
        for s in stops:
            try:
                times.append(datetime.fromisoformat(s["appt_start"]) if s.get("appt_start") else None)
            except ValueError:
                times.append("bad")
        add("Appointment times readable", "bad" not in times, "")
        real = [t for t in times if isinstance(t, datetime)]
        add("Stops are in time order", real == sorted(real), "")
        pu, de = next((s for s in stops if s["kind"] == "pickup"), {}), next((s for s in reversed(stops) if s["kind"] == "delivery"), {})
        r = conn.execute("select * from app.rate_check(%s::bigint, %s::numeric, %s, %s, %s, %s)", (
            round((rate or 0) * 100), x.get("loaded_miles"), pu.get("city"), pu.get("state"), de.get("city"), de.get("state"))).fetchone()
        if r:
            src = {"given": "", "past loads": " (miles from your past loads)", "map distance": " (miles estimated from the map)"}[r["miles_from"]]
            add("Rate covers your costs", r["covers_costs"], f"${r['rate_per_mile_cents'] / 100:.2f} a mile over {r['miles']:,.0f} miles{src}; you need about ${r['floor_per_mile_cents'] / 100:.2f}"
                + ("" if r["covers_costs"] else f". Ask for ${r['short_cents'] / 100:,.0f} more"))
        ln = x.get("load_number")
        if ln:
            dup = conn.execute("select id from loads where load_number = %s or trip_id = %s limit 1", (ln, ln)).fetchone()
            add("Load number is new", dup is None, f"already exists as load #{dup['id']}" if dup else ln)
            if dup:
                sugg["existing_load_id"] = dup["id"]
        else:
            add("Load number found", False, "no load/reference number")

    reefer = x.get("reefer") or {}
    t = reefer.get("temp_f")
    if t is not None:
        # the sign counts: "10" must not be accepted when the paper says "-10" ("34-36" is a range, not a minus)
        shown = not text or re.search(rf"(?<![\d.])(?<!(?<!\d)-){re.escape(f'{t:g}')}(?:\.0)?(?!\d)", re.sub("[–−]", "-", doc_text)) is not None
        add("Reefer temperature makes sense", -30 <= t <= 80 and shown, f"{t:g}°F" + ("" if shown else " isn't written in the document — check it"))
        if t > 5 and re.search(r"frozen|ice cream", f"{x.get('commodity') or ''} {doc_text}", re.I):
            add("Temperature fits frozen freight", False, f"{t:g}°F is warm for frozen freight — is a minus sign missing?")
    elif kind in ("rate_confirmation", "load_tender") and re.search(r"reefer|refrigerat", x.get("equipment") or "", re.I):
        add("Reefer temperature found", False, "reefer load without a set temperature — ask the broker")
    if kind == "pod":
        pod = x.get("pod") or {}
        add("Signed by the receiver", pod.get("signed") is True, pod.get("signed_by") or ("" if pod.get("signed") else "no signature seen — open the picture"))
        add("No shortage or damage noted", not pod.get("problems"), pod.get("problems") or "")
    if kind == "lumper_receipt":
        amt = (x.get("lumper") or {}).get("amount")
        shown = amt is not None and (not text or any(_norm(v) in text for v in (f"{amt:,.2f}", f"{amt:.2f}", f"{amt:g}")))
        add("Lumper amount found", bool(amt and amt > 0 and shown), f"${amt:,.2f}" if amt else "no amount")

    if kind in ("rate_confirmation", "load_tender", "remittance", "invoice"):
        b = x.get("broker") or {}
        row = None
        if b.get("mc"):
            mc = re.sub(r"\D", "", b["mc"])
            row = conn.execute("select id, name from customers where regexp_replace(coalesce(mc,''), '\\D', '', 'g') = %s limit 1", (mc,)).fetchone() if mc else None
        if not row and b.get("name"):
            row = conn.execute("select id, name from customers where lower(name) = lower(%s) or name ilike %s limit 1",
                               (b["name"], f"%{b['name'][:24]}%")).fetchone()
        add("Customer recognized", row is not None, row["name"] if row else f"new: {b.get('name') or 'unknown'}")
        if row:
            sugg["customer_id"] = row["id"]

    if kind in ("bol", "pod", "lumper_receipt"):
        ln = x.get("load_number") or ""
        refs = [r for r in re.split(r"[,;\s]+", f"{ln} {x.get('reference_numbers') or ''}") if len(r) >= 4]
        row = None
        for r in refs:
            row = conn.execute("select id, coalesce(load_number, trip_id) ref from loads where load_number = %s or trip_id = %s or reference_numbers ilike %s limit 1",
                               (r, r, f"%{r}%")).fetchone()
            if row:
                break
        add("Matched to a load", row is not None, f"load {row['ref']}" if row else "no load with these numbers")
        if row:
            sugg["load_id"] = row["id"]

    if kind == "remittance":
        found = []
        for p in x.get("payments") or []:
            inv = None
            if p.get("invoice_number"):
                inv = conn.execute("select invoice_id, invoice_number, balance_cents from invoice_balances where invoice_number = %s", (p["invoice_number"],)).fetchone()
            if not inv and p.get("load_number"):
                inv = conn.execute("""select b.invoice_id, b.invoice_number, b.balance_cents from invoice_lines il join loads l on l.id = il.load_id
                                       join invoice_balances b on b.invoice_id = il.invoice_id where (l.load_number = %s or l.trip_id = %s) and b.status <> 'void' limit 1""",
                                   (p["load_number"], p["load_number"])).fetchone()
            found.append({"invoice_id": inv["invoice_id"] if inv else None, "invoice_number": inv["invoice_number"] if inv else None,
                          "amount_cents": round(p["amount"] * 100), "balance_cents": int(inv["balance_cents"]) if inv else None})
        add("Every payment matched to an invoice", all(f["invoice_id"] for f in found) and found != [], f"{sum(1 for f in found if f['invoice_id'])}/{len(found)} matched")
        sugg["payments"] = found
    exp = extract_expiry_date(x, doc_text)
    if exp or kind in COMPLIANCE_KINDS:
        add("Expiration date found", exp is not None, exp or "not printed cleanly — set on the document")
        if exp:
            sugg["expires_on"] = exp
    return checks, sugg


def title_for(x: dict) -> str:
    k = (x.get("doc_kind") or "document").replace("_", " ")
    b = (x.get("broker") or {}).get("name")
    stops = x.get("stops") or []
    route = f"{stops[0].get('city')}, {stops[0].get('state')} → {stops[-1].get('city')}, {stops[-1].get('state')}" if len(stops) >= 2 else ""
    parts = [k.capitalize(), x.get("load_number"), b, route, f"${x['rate_total']:,.2f}" if x.get("rate_total") else None]
    return " · ".join(p for p in parts if p)


def inbox_kind(x: dict) -> str:
    k = x.get("doc_kind")
    if k in ("rate_confirmation", "load_tender"):
        return "load_draft"
    if k == "remittance":
        return "payment"
    if k in ("bol", "pod", "lumper_receipt", "invoice", "fuel_receipt"):
        return "document"
    return "other"


def read_into_inbox(conn, *, source: str, attachments: list[Attachment], email_id: int | None, document_id: int | None,
                    context: str = "", sender: str | None = None) -> int:
    """Ask the AI, run checks, store an inbox item. Returns its id."""
    prompt = (f"{context}\n\n" if context else "") + PROMPT
    data, prov, model = structured(SYSTEM, prompt, SCHEMA, attachments)
    doc_text = "\n".join(a.text for a in attachments if a.text) + "\n" + context
    checks, sugg = run_checks(data, doc_text, conn)
    proposal, diff, fmcsa = None, None, None
    if inbox_kind(data) == "load_draft":
        from . import fmcsa as broker_check
        from . import revisions
        fmcsa = broker_check.check_broker(conn, data.get("broker") or {}, sender, sugg.get("customer_id"))
        if fmcsa:
            checks.append({"name": "Broker looks genuine", "ok": fmcsa["level"] == "ok", "detail": fmcsa["reason"]})
        # appointments as real moments: the paper shows the facility's own time, the load form works in company (Central) time
        central = lambda t, st: (m.astimezone(CENTRAL).strftime("%Y-%m-%dT%H:%M") if (m := revisions.local_to_instant(t, st)) else None)  # noqa: E731
        sugg["stops_central"] = [{k: central(s.get(k), s.get("state")) for k in ("appt_start", "appt_end")} for s in data.get("stops") or []]
        if sugg.get("existing_load_id"):
            load, stops = revisions.saved(conn, sugg["existing_load_id"])
            checks = [c for c in checks if c["name"] != "Load number is new"]
            if load["customer_id"] and sugg.get("customer_id") and load["customer_id"] != sugg["customer_id"]:
                checks.append({"name": "Load number is new", "ok": False, "detail": "another broker's load already has this number"})
            else:
                diff = revisions.compare(load, stops, data)
                proposal = "load_revision" if diff else None
                checks.append({"name": "Compared with the saved load", "ok": True, "detail": f"{len(diff)} change(s)" if diff else "nothing changed"})
    if document_id and attachments and attachments[0].text.strip():   # OCR text makes photos/scans searchable too
        conn.execute("update documents set text_content = %s, text_extracted_at = now() where id = %s and coalesce(text_content, '') = ''",
                     (attachments[0].text.strip()[:500000], document_id))
    row = conn.execute(
        """insert into ai_inbox (source, email_id, document_id, kind, doc_kind, title, extracted, checks, suggestions, provider, model, ocr_engine, blur_score,
                                 proposal_type, diff_json, fmcsa_check)
           values (%s,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb) returning id""",
        (source, email_id, document_id, inbox_kind(data), data.get("doc_kind"), title_for(data)[:300],
         json.dumps(data), json.dumps(checks), json.dumps(sugg), prov, model,
         next((a.engine_used for a in attachments if a.engine_used), None), next((a.blur for a in attachments if a.blur is not None), None),
         proposal, json.dumps(diff) if diff else None, json.dumps(fmcsa) if fmcsa else None)).fetchone()
    return row["id"]
