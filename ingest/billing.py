"""Billing packet: one PDF with the invoice, rate confirmation, signed POD and lumper receipts, ready for the broker.

  python -m ingest billing-packet --invoice-id N --out FILE      make the PDF
  python -m ingest billing-packet --invoice-id N --draft         put it in the company mailbox as a draft

The draft is never sent: a person opens Gmail, looks at it and presses Send.
"""
from __future__ import annotations

import imaplib
import io
import re
import time
from email.message import EmailMessage
from pathlib import Path
from xml.sax.saxutils import escape

MAX_BYTES = 18 * 1024 * 1024        # Gmail's limit is 25 MB after encoding


def money(cents: int) -> str:
    return f"-${-cents / 100:,.2f}" if cents < 0 else f"${cents / 100:,.2f}"


def mc(number) -> str:
    """Saved as 123456, MC123456 or MC-123456 → MC 123456."""
    return "MC " + re.sub(r"(?i)^mc[\s#:-]*", "", str(number).strip())


def invoice_pdf(inv: dict, lines: list[dict]) -> bytes:
    """Same content as the printable invoice page in the app."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    base = ParagraphStyle("b", fontName="Helvetica", fontSize=10, leading=14)
    big = ParagraphStyle("h", parent=base, fontName="Helvetica-Bold", fontSize=16, leading=20)
    right, big_right = ParagraphStyle("r", parent=base, alignment=2), ParagraphStyle("hr", parent=big, alignment=2)
    p = lambda text, style=base: Paragraph(escape(str(text or "")).replace("\n", "<br/>"), style)  # noqa: E731
    day = lambda d: f"{d:%b %d, %Y}"  # noqa: E731
    ids = " · ".join(x for x in (inv["usdot"] and f"USDOT {inv['usdot']}", inv["mc"] and mc(inv["mc"])) if x)
    head = Table([[[p(inv["e_name"], big), p(" · ".join(x for x in (inv["e_address"], inv["e_phone"]) if x)), p(ids)],
                   [p("INVOICE", big_right), p(inv["invoice_number"], right), p(f"Issued {day(inv['issue_date'])}", right), p(f"Due {day(inv['due_date'])}", right)]]],
                 colWidths=[295, 205], style=TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    rows = [[p("Description"), p("Amount", right)]] + [[p(x["description"]), p(money(x["amount_cents"]), right)] for x in lines]
    rows.append([p("Total"), p(money(inv["total_cents"]), right)])
    if inv["paid_cents"]:
        rows += [[p("Paid"), p(money(-inv["paid_cents"]), right)], [p("Balance due"), p(money(inv["balance_cents"]), right)]]
    table = Table(rows, colWidths=[395, 105], repeatRows=1, style=TableStyle([
        ("LINEBELOW", (0, 0), (-1, -1), 0.5, colors.lightgrey), ("LINEABOVE", (0, len(lines) + 1), (-1, len(lines) + 1), 1.2, colors.black), ("LEFTPADDING", (0, 0), (0, -1), 0)]))
    out = io.BytesIO()
    story = [head, Spacer(1, 24), p("Bill to"), p(inv["c_name"] + (f" · {mc(inv['c_mc'])}" if inv["c_mc"] else "")), p(inv["c_address"]), Spacer(1, 20), table]
    if inv.get("remit_to"):       # sold to a factoring company: the broker must pay them, not us
        story += [Spacer(1, 16), p("This invoice has been assigned. Pay only to:"), p(inv["remit_to"])]
    if inv["notes"]:
        story += [Spacer(1, 16), p(inv["notes"])]
    SimpleDocTemplate(out, pagesize=letter, leftMargin=50, rightMargin=50, topMargin=50, bottomMargin=50, title=f"Invoice {inv['invoice_number']}").build(story)
    return out.getvalue()


def pick(docs: list[dict], loads: list[dict], lumper_loads: set[int]) -> tuple[list[dict], list[str]]:
    """Papers in the order brokers want them, and what's missing. docs: id, load_id, doc_type (newest first)."""
    chosen, missing = [], []
    for ld in loads:
        of = lambda *types: [d for d in docs if d["load_id"] == ld["id"] and d["doc_type"] in types]  # noqa: E731, B023
        rate, pod, lumper = of("rate_con")[:1], of("pod") or of("bol"), of("lumper")      # the newest rate con replaces earlier ones
        chosen += rate + pod[::-1] + lumper[::-1]
        missing += [f"{what} for load {ld['ref']}" for what, got in (("rate confirmation", rate), ("signed POD", of("pod"))) if not got]
        if ld["id"] in lumper_loads and not lumper:
            missing.append(f"lumper receipt for load {ld['ref']}")
    return chosen, missing


def merge(first: bytes, docs: list[dict]) -> tuple[bytes, list[str]]:
    from pypdf import PdfReader, PdfWriter

    from .telegram_bot import stitch
    out, bad = PdfWriter(), []
    out.append(PdfReader(io.BytesIO(first)))
    for d in docs:
        try:
            data = Path(d["stored_path"]).read_bytes()
            if d["mime"].startswith("image/"):
                data = stitch([data])
            out.append(PdfReader(io.BytesIO(data)), import_outline=False)
        except Exception:  # noqa: BLE001 — a damaged file is named, not silently left out
            bad.append(f"{d['doc_type']} “{d['file_name']}” couldn't be opened")
    buf = io.BytesIO()
    out.write(buf)
    return buf.getvalue(), bad


def build(conn, invoice_id: int) -> dict:
    """→ {pdf, invoice, loads, missing} or {error}."""
    inv = conn.execute("""select b.invoice_number, b.issue_date, b.due_date, b.status, b.total_cents, b.paid_cents, b.balance_cents::bigint balance_cents, i.notes,
                                 e.name e_name, e.address e_address, e.phone e_phone, e.usdot, e.mc, c.name c_name, c.address c_address, c.mc c_mc, c.email c_email,
                                 (select fc.name || coalesce(E'\n' || nullif(trim(fc.remit_to), ''), '') from factored_invoices f join factoring_batches fb on fb.id = f.batch_id
                                    join factoring_companies fc on fc.id = fb.company_id where f.invoice_id = b.invoice_id and f.status = 'open') remit_to
                            from invoice_balances b join invoices i on i.id = b.invoice_id join entities e on e.id = b.entity_id join customers c on c.id = b.customer_id
                           where b.invoice_id = %s""", (invoice_id,)).fetchone()
    if not inv:
        return {"error": "Invoice not found"}
    if inv["status"] == "void":
        return {"error": "This invoice is void"}
    lines = conn.execute("select load_id, load_expense_id, description, amount_cents from invoice_lines where invoice_id = %s order by id", (invoice_id,)).fetchall()
    ids = list(dict.fromkeys(x["load_id"] for x in lines if x["load_id"]))
    loads = conn.execute("select id, coalesce(load_number, trip_id) ref from loads where id = any(%s) order by array_position(%s::bigint[], id)", (ids, ids)).fetchall()
    docs = conn.execute("""select id, load_id, doc_type, file_name, mime, stored_path from documents
                            where load_id = any(%s) and not archived and doc_type in ('rate_con','pod','bol','lumper') order by id desc""", (ids,)).fetchall()
    lumper = {r["load_id"] for r in conn.execute("select load_id from load_expenses where load_id = any(%s) and kind = 'lumper' and billable", (ids,))}
    chosen, missing = pick(docs, loads, lumper)
    pdf, bad = merge(invoice_pdf(inv, lines), chosen)
    if len(pdf) > MAX_BYTES:
        return {"error": f"The packet is {len(pdf) / 1e6:.0f} MB, too large to email. Send the papers separately."}
    return {"pdf": pdf, "invoice": inv, "loads": loads, "missing": missing + bad}


def message(sender: str, packet: dict) -> EmailMessage:
    inv, refs = packet["invoice"], ", ".join(x["ref"] for x in packet["loads"])
    m = EmailMessage()
    m["From"] = sender
    if inv["c_email"]:
        m["To"] = inv["c_email"]
    one_line = lambda s: re.sub(r"\s+", " ", s)  # noqa: E731
    m["Subject"] = one_line(f"Invoice {inv['invoice_number']}" + (f" - load {refs}" if refs else "") + f" - {inv['e_name']}")
    m.set_content(f"Hello,\n\nPlease find attached invoice {inv['invoice_number']} for {money(inv['balance_cents'])}" + (f" (load {refs})" if refs else "")
                  + f", with the supporting documents.\nPayment is due {inv['due_date']:%B %d, %Y}.\n\nThank you,\n{inv['e_name']}\n" + (f"{inv['e_phone']}\n" if inv["e_phone"] else ""))
    m.add_attachment(packet["pdf"], maintype="application", subtype="pdf", filename=re.sub(r"[^\w.-]", "_", f"{inv['invoice_number']}_packet.pdf"))
    return m


def drafts_folder(imap) -> str | None:
    """Gmail names the folder in the account's language, so look for the \\Drafts mark, not the name."""
    typ, rows = imap.list()
    for r in rows or []:
        m = re.match(rb'\((?P<flags>[^)]*)\) (?:"[^"]*"|NIL) (?P<name>.+)$', r if isinstance(r, bytes) else b"")
        if typ == "OK" and m and rb"\drafts" in m["flags"].lower():
            return m["name"].decode()
    return None


def save_draft(imap, msg: EmailMessage) -> None:
    folder = drafts_folder(imap)
    if not folder:
        raise RuntimeError("This mailbox has no Drafts folder")
    typ, data = imap.append(folder, r"(\Draft)", imaplib.Time2Internaldate(time.time()), msg.as_bytes())
    if typ != "OK":
        raise RuntimeError("The mailbox didn't accept the draft")


def run(conn, invoice_id: int, out: str | None, draft: bool) -> dict:
    if not conn.execute("select app.can(%s) ok", ("finance.edit" if draft else "finance.view",)).fetchone()["ok"]:
        return {"error": "Your role can't do this"}
    packet = build(conn, invoice_id)            # as the person asking: they only get papers they may see
    if "error" in packet:
        return packet
    result = {"invoice_number": packet["invoice"]["invoice_number"], "missing": packet["missing"], "bytes": len(packet["pdf"])}
    if out:
        Path(out).write_bytes(packet["pdf"])
    if not draft:
        return result
    r = to_drafts(conn, lambda sender: message(sender, packet))
    return r if "error" in r else {**result, **r, "to": packet["invoice"]["c_email"]}


def to_drafts(conn, make, mailbox: str | None = None) -> dict:
    """Saves make(sender address) as a draft in the company's mailbox (this one, else the first). Never sends. → {draft, mailbox} or {error}"""
    from .db import connect
    org = conn.execute("select app.org_id() o").fetchone()["o"]
    auto = conn.execute("select user_id from app.automation_users() where org_id = %s", (org,)).fetchone()
    conn.commit()
    if not auto:
        return {"error": "This company has no active owner account to use its mailbox"}
    with connect(auto["user_id"]) as w:         # the mailbox password is readable only by the worker
        w.execute("select set_config('app.worker', '1', false)")
        box = w.execute("select id, address, imap_host from mailboxes where active order by address is not distinct from %s desc, id limit 1", (mailbox,)).fetchone()
        pw = box and w.execute("select app.mailbox_secret(%s) p", (box["id"],)).fetchone()["p"]
    if not pw:
        return {"error": "No mailbox is connected (Admin → Email)"}
    try:
        with imaplib.IMAP4_SSL(box["imap_host"], timeout=60) as imap:
            imap.login(box["address"], pw)
            save_draft(imap, make(box["address"]))
    except Exception as e:  # noqa: BLE001
        return {"error": f"The draft couldn't be saved: {str(e)[:200]}"}
    return {"draft": True, "mailbox": box["address"]}
