"""Emails to the broker about one load, written from ABN's own records (no AI): status, running late, detention, POD.

  python -m ingest broker-email --load-id N --kind status            show the text
  python -m ingest customer-email --id N --kind invoice|portal [--draft]   an unpaid invoice, or the link to the customer's own page
  python -m ingest broker-email --load-id N --kind detention --draft   put it in the company mailbox as a draft

The draft answers the email the rate confirmation came with, when there is one. ABN never sends it: a person reads it and presses Send.
It says only what a broker may know: no driver name or phone, no rate, nothing about other loads.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path

from .billing import to_drafts
from .fmcsa import FREE_MAIL, domain, same_company
from .timezones import tz_for

MAX_POD = 15 * 1024 * 1024


def at(ts: datetime | None, state: str | None) -> str:
    """The stop's own local time: Mon Dec 14, 8:00 AM CST"""
    return "" if ts is None else re.sub(r"(?<= )0", "", f"{ts.astimezone(tz_for(state)):%a %b %d, %I:%M %p %Z}")


def place(s: dict) -> str:
    return ", ".join(x for x in (s["facility"], s["city"], s["state"]) if x) or s["kind"]


def waiting(s: dict, free_hours: float, now: datetime) -> dict | None:
    """Time at one stop, from the appointment when the truck came early. None when it wasn't there or within the free time."""
    if not s["arrived_at"]:
        return None
    start, end = max(x for x in (s["arrived_at"], s["appt_start"]) if x), s["departed_at"] or now
    hours = (end - start).total_seconds() / 3600
    return {"start": start, "end": s["departed_at"], "hours": hours, "over": hours - free_hours} if hours > free_hours else None


def hm(hours: float) -> str:
    m = int(hours * 60)
    return f"{m // 60} h {m % 60:02d} min"


def stop_line(s: dict) -> str:
    kind = {"pickup": "Pickup", "delivery": "Delivery"}.get(s["kind"], "Stop")
    if s["departed_at"]:
        done = f"arrived {at(s['arrived_at'], s['state'])}, left {at(s['departed_at'], s['state'])}" if s["arrived_at"] else f"left {at(s['departed_at'], s['state'])}"
    elif s["arrived_at"]:
        done = f"arrived {at(s['arrived_at'], s['state'])}, still there"
    elif s["eta_now"]:
        done = f"ETA {at(s['eta_now'], s['state'])}" + (f" (appointment {at(s['appt_start'], s['state'])})" if s["appt_start"] else "")
    else:
        done = f"appointment {at(s['appt_start'], s['state'])}" if s["appt_start"] else "not there yet"
    return f"{kind} - {place(s)}: {done}"


def text(kind: str, load: dict, stops: list[dict], free_hours: float, link: str | None, now: datetime) -> tuple[str, str] | str:
    """→ (subject, body), or why there's nothing to write."""
    ref, sign = load["ref"], "\n\nThank you,\n" + load["carrier"] + (f"\n{load['phone']}" if load["phone"] else "")
    track = f"\n\nLive status: {link}" if link else ""
    if kind == "status":
        if not stops:
            return "This load has no stops"
        return f"Load {ref} - status", f"Hello,\n\nStatus of load {ref}:\n\n" + "\n".join(stop_line(s) for s in stops) + track + sign
    if kind == "late":
        s = next((s for s in stops if not s["arrived_at"] and not s["departed_at"]), None)
        due = s and (s["appt_end"] or s["appt_start"])
        if not s or not due:
            return "There is no upcoming stop with an appointment"
        if not (s["eta_now"] and s["eta_now"] > due) and not now > due:
            return "The truck isn't late for its next stop"
        eta = f"The new ETA is {at(s['eta_now'], s['state'])}." if s["eta_now"] and s["eta_now"] > now else "I will send the new ETA as soon as I have it."
        return (f"Load {ref} - running late for {s['kind']} in {s['city'] or 'the next stop'}",
                f"Hello,\n\nThe truck on load {ref} will be late for the {s['kind']} at {place(s)}.\nThe appointment was {at(due, s['state'])}. {eta}\n\n"
                "Please let the facility know, and tell me if the appointment has to be moved." + track + sign)
    if kind == "detention":
        waits = [(s, w) for s in stops if (w := waiting(s, free_hours, now))]
        if not waits:
            return f"The truck hasn't waited longer than the {free_hours:g} free hours at any stop"
        rows = []
        for s, w in waits:
            early = f" (arrived early, {at(s['arrived_at'], s['state'])})" if s["appt_start"] and s["arrived_at"] < s["appt_start"] else ""
            rows.append(f"{place(s)}\n  Counted from: {at(w['start'], s['state'])}{early}\n  Left: {at(w['end'], s['state']) if w['end'] else 'still waiting'}\n"
                        f"  Time there: {hm(w['hours'])}, {hm(w['over'])} over the {free_hours:g} free hours")
        still = any(w["end"] is None for _, w in waits)
        return (f"Load {ref} - detention" + (" started" if still else ""),
                f"Hello,\n\nThis is to notify you of detention on load {ref}:\n\n" + "\n\n".join(rows)
                + "\n\nPlease confirm the detention and send a revised rate confirmation." + (" I will send the final times when the truck leaves." if still else "") + track + sign)
    if not load["pod"]:
        return "There is no signed POD or BOL on this load yet"
    return f"Load {ref} - POD", f"Hello,\n\nPlease find attached the signed POD for load {ref}, delivered {at(load['delivered_at'], load['dest_state'])}." + sign


def gather(conn, load_id: int, now: datetime) -> dict | None:
    load = conn.execute("""select l.id, coalesce(l.load_number, l.trip_id, l.id::text) ref, l.delivered_at, l.dest_state, l.dispatch_status, e.name carrier, e.phone, c.id customer_id, c.email customer_email, c.verified_domains
                             from loads l join entities e on e.id = l.entity_id left join customers c on c.id = l.customer_id where l.id = %s""", (load_id,)).fetchone()
    if not load:
        return None
    stops = conn.execute("select kind, facility, city, state, appt_start, appt_end, arrived_at, departed_at, eta, eta_at from load_stops where load_id = %s order by seq", (load_id,)).fetchall()
    for s in stops:          # an ETA worked out long ago says nothing now
        s["eta_now"] = s["eta"] if s["eta"] and s["eta_at"] and (now - s["eta_at"]).total_seconds() < 3600 else None
    load["pod"] = conn.execute("""select file_name, mime, stored_path from documents where load_id = %s and not archived and doc_type in ('pod', 'bol')
                                   order by doc_type = 'pod' desc, id desc limit 1""", (load_id,)).fetchone()
    load["mail"] = conn.execute("""select e.from_addr, e.subject, e.message_id, e.mailbox from documents d join email_messages e on e.id = d.email_id
                                    where d.load_id = %s and d.doc_type = 'rate_con' and e.from_addr is not null order by d.id desc limit 1""", (load_id,)).fetchone()
    return {"load": load, "stops": stops}


def receiver(load: dict) -> tuple[str | None, str | None]:
    """→ (address, warning). The person who sent the rate confirmation, unless their address doesn't belong to this broker."""
    known = [d.lower().lstrip("@") for d in load["verified_domains"] or []]
    own = domain(load["customer_email"])
    if not known and own and own not in FREE_MAIL:
        known = [own]
    sender = load["mail"] and load["mail"]["from_addr"]
    if not sender:
        return load["customer_email"], None
    if known and not any(same_company(domain(sender), k) for k in known):
        return load["customer_email"], f"The rate confirmation came from {sender}, but this broker uses {', '.join(known)}. Check with the broker by phone before you write to them."
    return sender, None


def message(sender: str, to: str | None, subject: str, body: str, reply: dict | None, pod: dict | None) -> EmailMessage:
    one_line = lambda x: re.sub(r"\s+", " ", x or "").strip()  # noqa: E731
    m = EmailMessage()
    m["From"] = sender
    if to:
        m["To"] = one_line(to)
    if reply:
        old = one_line(reply["subject"])
        m["Subject"] = old if old.lower().startswith("re:") else f"Re: {old}" if old else subject
        if re.fullmatch(r"<[^<>\s]+>", reply["message_id"] or ""):
            m["In-Reply-To"] = m["References"] = reply["message_id"]
    else:
        m["Subject"] = one_line(subject)
    m.set_content(body + "\n")
    if pod:
        kind, _, sub = pod["mime"].partition("/")
        m.add_attachment(Path(pod["stored_path"]).read_bytes(), maintype=kind, subtype=sub, filename=re.sub(r"[^\w.-]", "_", pod["file_name"]))
    return m


def tracking_link(conn, load: dict) -> str | None:
    from .alert_mail import base_url
    base = base_url(conn)
    if not base or not base.startswith("https://") or load["dispatch_status"] in ("completed", "cancelled"):
        return None
    if not conn.execute("select app.can('dispatch.edit') ok").fetchone()["ok"]:
        return None
    return f"{base}/track/{conn.execute('select app.create_tracking_link(%s) t', (load['id'],)).fetchone()['t']}"


def run(conn, load_id: int, kind: str, draft: bool, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    if not conn.execute("select app.can(%s) ok", ("dispatch.edit" if draft else "dispatch.view",)).fetchone()["ok"]:
        return {"error": "Your role can't do this"}
    got = gather(conn, load_id, now)
    if not got:
        return {"error": "Load not found"}
    load = got["load"]
    r = conn.execute("select value #>> '{}' v from settings where key = 'detention_free_hours'").fetchone()
    try:
        free = float(r["v"]) if r else 2.0
    except ValueError:
        free = 2.0
    written = text(kind, load, got["stops"], free, tracking_link(conn, load) if draft else None, now)
    if isinstance(written, str):
        return {"error": written}
    subject, body = written
    to, warning = receiver(load)
    reply = load["mail"] if load["mail"] and to == load["mail"]["from_addr"] else None
    pod = load["pod"] if kind == "pod" else None
    if pod and (not Path(pod["stored_path"]).is_file() or Path(pod["stored_path"]).stat().st_size > MAX_POD):
        return {"error": "The POD file is missing or too large to email"}
    out = {"to": to, "subject": subject, "body": body, "reply": bool(reply), "warning": warning, "attachment": pod and pod["file_name"]}
    if not draft:
        return out
    saved = to_drafts(conn, lambda sender: message(sender, to, subject, body, reply, pod), reply and reply["mailbox"])
    if "error" in saved:
        return saved
    conn.execute("insert into load_events (load_id, kind, body) values (%s, 'note', %s)", (load_id, f"Email draft to the broker saved ({kind}){f': {to}' if to else ''}"))
    conn.commit()
    return {**out, **saved}


# ───────────── customers: an unpaid invoice, and the link to their own page ─────────────
def customer_text(conn, kind: str, record: int, draft: bool) -> dict:
    """→ {to, subject, body, attach} or {error}"""
    from .alert_mail import base_url
    from .billing import invoice_pdf, money
    if kind == "invoice":
        inv = conn.execute("""select b.invoice_number, b.issue_date, b.due_date, b.status, b.total_cents, b.paid_cents, b.balance_cents::bigint balance_cents, current_date - b.due_date late, i.notes,
                                     e.name e_name, e.address e_address, e.phone e_phone, e.usdot, e.mc, c.name c_name, c.address c_address, c.mc c_mc, c.email c_email,
                                     (select fc.name || coalesce(E'\\n' || nullif(trim(fc.remit_to), ''), '') from factored_invoices f join factoring_batches fb on fb.id = f.batch_id
                                        join factoring_companies fc on fc.id = fb.company_id where f.invoice_id = b.invoice_id and f.status = 'open') remit_to
                                from invoice_balances b join invoices i on i.id = b.invoice_id join entities e on e.id = b.entity_id join customers c on c.id = b.customer_id
                               where b.invoice_id = %s""", (record,)).fetchone()
        if not inv:
            return {"error": "Invoice not found"}
        if inv["status"] != "sent":
            return {"error": "This invoice was never sent" if inv["status"] == "draft" else "This invoice is void"}
        if inv["balance_cents"] <= 0:
            return {"error": "This invoice is paid"}
        when = f"was due on {inv['due_date']:%B %d, %Y}" if inv["late"] > 0 else "is due today" if inv["late"] == 0 else f"is due on {inv['due_date']:%B %d, %Y}"
        part = f" ({money(inv['paid_cents'])} of {money(inv['total_cents'])} is already paid)" if inv["paid_cents"] else ""
        # sold to a factoring company: money sent to us instead would have to be paid again
        pay = "Please send the payment to:\n" + inv["remit_to"] + "\n\n" if inv["remit_to"] else ""
        body = (f"Hello,\n\nInvoice {inv['invoice_number']} for {money(inv['balance_cents'])}{part} {when}. A copy is attached.\n\n{pay}"
                f"If the payment is already on its way, please tell us the date. If something is missing on your side, reply and we will send it.\n\nThank you,\n{inv['e_name']}\n" + (inv["e_phone"] or "")).rstrip()
        lines = conn.execute("select load_id, load_expense_id, description, amount_cents from invoice_lines where invoice_id = %s order by id", (record,)).fetchall()
        name = re.sub(r"[^\w.-]", "_", f"{inv['invoice_number']}.pdf")
        return {"to": inv["c_email"], "subject": f"Invoice {inv['invoice_number']} - {'payment overdue' if inv['late'] > 0 else 'payment reminder'} - {inv['e_name']}", "body": body, "attach": (name, invoice_pdf(inv, lines))}
    c = conn.execute("select c.name, c.email, o.name org from customers c join orgs o on o.id = c.org_id where c.id = %s and c.active and c.merged_into is null", (record,)).fetchone()
    if not c:
        return {"error": "Customer not found"}
    base = base_url(conn)
    if not base or not base.startswith("https://"):
        return {"error": "A customer can only open this from the internet: first set the public address of ABN (Admin → Preferences)"}
    if draft:
        r = conn.execute("select app.create_customer_portal_link(%s, 90) t", (record,)).fetchone()["t"]
        until = conn.execute("select expires_at from customer_portal_links where token = %s", (r,)).fetchone()["expires_at"]
        link, until = f"{base}/customer/{r}", f"until {until:%B %d, %Y}"
    else:
        link, until = f"{base}/customer/…", "for 90 days"
    return {"to": c["email"], "subject": f"Your loads and invoices - {c['org']}", "attach": None,
            "body": f"Hello,\n\nOn this page you can see your loads with {c['org']}, their status, and your invoices:\n\n{link}\n\nIt works without a password {until}, so please share it only inside your company.\n\nThank you,\n{c['org']}"}


def customer_run(conn, kind: str, record: int, draft: bool) -> dict:
    """The text, and with draft=True the same saved in Gmail Drafts. ABN never sends it."""
    if not conn.execute("select app.can(%s) ok", ("finance.edit" if draft else "finance.view",)).fetchone()["ok"]:
        return {"error": "Your role can't do this"}
    t = customer_text(conn, kind, record, draft)
    if "error" in t:
        return t
    out = {"to": t["to"], "subject": t["subject"], "body": t["body"], "attachment": t["attach"] and t["attach"][0]}
    if not draft:
        return out

    def make(sender: str) -> EmailMessage:
        m = message(sender, t["to"], t["subject"], t["body"], None, None)
        if t["attach"]:
            m.add_attachment(t["attach"][1], maintype="application", subtype="pdf", filename=t["attach"][0])
        return m
    saved = to_drafts(conn, make)
    return saved if "error" in saved else {**out, **saved}
