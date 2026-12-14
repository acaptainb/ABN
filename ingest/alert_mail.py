"""Notifications by email, for people who turned them on for themselves (Notifications page; off by default).

Goes from the company's own mailbox (Admin → Email) to the person's own sign-in address, never to anyone else: no drivers, no brokers.
Everything waiting for one person goes in one email. A report is attached as a PDF.

`queue()` sends what someone in the office asked for: invite and reset links, and reminders to drivers (outbound_emails). The database takes
only addresses of the company's own people. Customers and brokers get a Gmail draft instead (broker_mail.py, billing.py).
"""
from __future__ import annotations

import re
import smtplib
import time
from email.message import EmailMessage

PAUSE = 1800                                  # after the mailbox refuses: Gmail locks accounts that keep trying a wrong password
_wait_until: dict[int, float] = {}            # mailbox id → when to try again


def smtp_host(imap_host: str) -> str:
    return re.sub(r"^imap\b", "smtp", imap_host.strip().lower())


def one_line(s: str | None) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def message(sender: str, items: list[dict], base_url: str | None, files: list[tuple[str, bytes]] = ()) -> EmailMessage:
    """items: one person's notifications, most urgent first."""
    m = EmailMessage()
    m["From"], m["To"] = sender, one_line(items[0]["email"])
    first = one_line(items[0]["title"])[:150]
    m["Subject"] = f"ABN: {first}" + (f" and {len(items) - 1} more" if len(items) > 1 else "")
    m["Auto-Submitted"] = "auto-generated"                      # no out-of-office replies to it
    blocks = []
    for n in items:
        block = ("URGENT: " if n["severity"] == "high" else "") + one_line(n["title"])
        if n["body"]:
            block += "\n" + one_line(n["body"])
        if base_url and (n["link"] or "").startswith("/"):
            block += f"\n{base_url}{n['link']}"
        blocks.append(block)
    m.set_content("\n\n".join(blocks) + "\n\n--\nYou turned these emails on in ABN, on the Notifications page. You can turn them off there.\n")
    for name, data in files:
        m.add_attachment(data, maintype="application", subtype="pdf", filename=name)
    return m


def report_files(user_id: int, items: list[dict]) -> list[tuple[str, bytes]]:
    """Read as the person receiving it, so a role that was reduced since doesn't get the report."""
    ids = [int(n["dedupe_key"].split(":")[1]) for n in items if n["kind"] == "report" and re.fullmatch(r"report:\d+", n["dedupe_key"] or "")]
    if not ids:
        return []
    from .db import connect
    from .reports import pdf
    with connect(user_id) as c:
        rows = c.execute("select title, summary, content from scheduled_reports where id = any(%s)", (ids,)).fetchall()
    return [(re.sub(r"[^\w.-]+", "_", r["title"]) + ".pdf", pdf(r)) for r in rows]


def base_url(conn) -> str | None:
    r = conn.execute("select value #>> '{}' v from settings where key = 'app_url'").fetchone()
    v = ((r and r["v"]) or "").rstrip("/")
    return v if re.fullmatch(r"https://[\w.-]+(:\d+)?|http://localhost(:\d+)?", v) else None


def queue(conn) -> dict:
    """One company (worker, as its owner): emails someone asked for. Marked before sending, so nothing is ever sent twice."""
    box = conn.execute("select id, address, imap_host from mailboxes where active order by id limit 1").fetchone()
    if not box or time.monotonic() < _wait_until.get(box["id"], 0):
        return {}
    items = conn.execute("select * from app.outbound_take()").fetchall()
    conn.commit()
    if not items:
        return {}
    waiting, sent = [n["id"] for n in items], 0

    def done(ids, error=None, again=False):
        conn.execute("select app.outbound_done(%s, %s, %s)", (ids, error, again))
        conn.commit()
    try:
        pw = conn.execute("select app.mailbox_secret(%s) p", (box["id"],)).fetchone()["p"]
        conn.commit()
        with smtplib.SMTP_SSL(smtp_host(box["imap_host"]), 465, timeout=60) as smtp:
            smtp.login(box["address"], pw)
            for n in items:
                m = EmailMessage()
                m["From"], m["To"], m["Subject"] = box["address"], one_line(n["recipient"]), one_line(n["subject"])
                m.set_content(n["body_text"] + "\n")
                waiting.remove(n["id"])                          # from here on it may have left
                try:
                    smtp.send_message(m)
                except smtplib.SMTPRecipientsRefused:
                    done([n["id"]], "The address was refused")
                except Exception as e:
                    done([n["id"]], f"Interrupted while sending ({type(e).__name__}). It may have arrived: ask before trying again.")
                    raise
                else:
                    done([n["id"]])
                    sent += 1
        _wait_until.pop(box["id"], None)
    except Exception as e:
        conn.rollback()
        if waiting:
            done(waiting, f"The mailbox couldn't be reached ({type(e).__name__})", True)
        _wait_until[box["id"]] = time.monotonic() + PAUSE
        raise RuntimeError(f"email from the company mailbox failed, next try in {PAUSE // 60} minutes: {type(e).__name__}") from e
    return {"asked_for": sent}


def run(conn) -> dict:
    """One company (worker, as its owner). Nothing is taken from the queue when there is no mailbox to send with."""
    box = conn.execute("select id, address, imap_host from mailboxes where active order by id limit 1").fetchone()
    if not box or time.monotonic() < _wait_until.get(box["id"], 0):
        return {}
    items = conn.execute("select * from app.email_take()").fetchall()
    conn.commit()
    if not items:
        return {}
    left = {n["id"] for n in items}
    by: dict[int, list[dict]] = {}
    for n in items:
        by.setdefault(n["user_id"], []).append(n)
    sent = refused = 0
    try:
        pw, url = conn.execute("select app.mailbox_secret(%s) p", (box["id"],)).fetchone()["p"], base_url(conn)
        with smtplib.SMTP_SSL(smtp_host(box["imap_host"]), 465, timeout=60) as smtp:
            smtp.login(box["address"], pw)
            for uid, mine in by.items():
                try:
                    smtp.send_message(message(box["address"], mine, url, report_files(uid, mine)))
                    sent += 1
                except smtplib.SMTPRecipientsRefused:            # a wrong address: trying again won't help, and the others still get theirs
                    refused += 1
                left -= {n["id"] for n in mine}
        _wait_until.pop(box["id"], None)
    except Exception as e:
        _wait_until[box["id"]] = time.monotonic() + PAUSE
        conn.rollback()
        conn.execute("select app.email_failed(%s)", (list(left),))
        conn.commit()
        raise RuntimeError(f"email from the company mailbox failed, next try in {PAUSE // 60} minutes: {type(e).__name__}") from e
    return {"emails": sent, "refused": refused}
