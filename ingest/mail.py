"""Email reader: Gmail (IMAP + app password) or a folder of .eml files (tests, DEMO).

Each new email is stored once (by Message-ID). Attachments become documents. Emails that look like
loads, paperwork or payments are read by the AI into the AI inbox; everything else is marked ignored.
Mail is never marked read, moved or deleted (IMAP opened read-only, BODY.PEEK).
"""
from __future__ import annotations

import email
import email.policy
import hashlib
import imaplib
import json
import os
import re
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import parseaddr, parsedate_to_datetime
from pathlib import Path

from .ai_client import AINotConfigured, Attachment
from .doctext import extract
from .reader import read_into_inbox

ROOT = Path(__file__).resolve().parent.parent / "data" / "documents"
KEYWORDS = re.compile(r"\b(rate con|rate confirmation|load (confirmation|tender|#|number)|tender|pick ?up|delivery|bol|bill of lading|pod|proof of delivery|"
                      r"remittance|payment advice|paid|invoice|lumper|appointment|reefer|dry van|broker)\b", re.I)
DOC_MIME = {"application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "text/plain", "text/csv"}


def _body_text(msg: EmailMessage) -> str:
    part = msg.get_body(preferencelist=("plain", "html"))
    if not part:
        return ""
    text = part.get_content()
    if part.get_content_type() == "text/html":
        text = re.sub(r"<(script|style)[\s\S]*?</\1>", " ", text, flags=re.I)
        text = re.sub(r"<br\s*/?>|</p>|</div>|</tr>", "\n", text, flags=re.I)
        text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"[ \t]+", " ", text).strip()[:20000]


def _attachments(msg: EmailMessage) -> list[Attachment]:
    out = []
    for part in msg.iter_attachments():
        mime = part.get_content_type()
        name = part.get_filename() or "attachment"
        if mime == "application/octet-stream" and name.lower().endswith(".pdf"):
            mime = "application/pdf"
        if mime not in DOC_MIME:
            continue
        data = part.get_payload(decode=True) or b""
        if not data or len(data) > 25 * 1024 * 1024:
            continue
        out.append(Attachment(name=name[-150:], mime=mime, data=data))
    return out


def _store_doc(conn, att: Attachment, email_id: int, category: str) -> int:
    org = conn.execute("select app.org_id() o").fetchone()["o"]
    sha = hashlib.sha256(att.data).hexdigest()
    ext = (Path(att.name).suffix.lower() or "")[:6]
    folder = ROOT / str(org) / sha[:2]
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{sha}{ext}"
    path.write_bytes(att.data)
    try:
        att.text = extract(str(path), att.mime)
    except Exception:
        att.text = ""
    row = conn.execute(
        """insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, source, email_id,
                                  text_content, text_extracted_at)
           values (%s, 'other', %s, %s, %s, %s, %s, %s, 'email', %s, nullif(%s, ''), now()) returning id""",
        (category, Path(att.name).stem[:200], att.name, att.mime, len(att.data), sha, str(path), email_id, att.text.strip())).fetchone()
    return row["id"]


def process_message(conn, raw: bytes, mailbox: str) -> dict:
    msg: EmailMessage = email.message_from_bytes(raw, policy=email.policy.default)  # type: ignore[assignment]
    mid = (msg.get("Message-ID") or "").strip() or "sha:" + hashlib.sha256(raw).hexdigest()
    if conn.execute("select 1 from email_messages where mailbox = %s and message_id = %s", (mailbox, mid)).fetchone():
        return {"skipped": 1}
    name, addr = parseaddr(msg.get("From", ""))
    try:
        received = parsedate_to_datetime(msg.get("Date")) if msg.get("Date") else datetime.now(timezone.utc)
    except (TypeError, ValueError):
        received = datetime.now(timezone.utc)
    body = _body_text(msg)
    atts = _attachments(msg)
    subject = str(msg.get("Subject", ""))[:500]
    row = conn.execute(
        """insert into email_messages (mailbox, message_id, from_addr, from_name, to_addr, subject, received_at, body_text, attachments)
           values (%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
        (mailbox, mid, addr, name, str(msg.get("To", ""))[:300], subject, received, body, len(atts))).fetchone()
    eid = row["id"]

    relevant = bool(atts) or bool(KEYWORDS.search(f"{subject}\n{body[:3000]}"))
    if msg.get("List-Unsubscribe") and not atts:
        relevant = False            # newsletters/marketing
    if not relevant:
        conn.execute("update email_messages set status = 'ignored', processed_at = now() where id = %s", (eid,))
        return {"ignored": 1}

    context = f"EMAIL BODY (from {name} <{addr}>, subject: {subject}):\n{body[:8000]}"
    made = 0
    try:
        if atts:
            for a in atts:
                doc_id = _store_doc(conn, a, eid, "load")
                item = read_into_inbox(conn, source="email", attachments=[a], email_id=eid, document_id=doc_id, context=context)
                made += 1
                kind = conn.execute("select doc_kind from ai_inbox where id = %s", (item,)).fetchone()["doc_kind"]
                doc_type = {"rate_confirmation": "rate_con", "load_tender": "rate_con", "bol": "bol", "pod": "pod", "invoice": "invoice",
                            "lumper_receipt": "lumper", "remittance": "payment"}.get(kind or "", "other")
                cat = "financial" if doc_type == "payment" else "load"
                conn.execute("update documents set doc_type = %s, category = %s where id = %s", (doc_type, cat, doc_id))
        else:
            read_into_inbox(conn, source="email", attachments=[], email_id=eid, document_id=None, context=context)
            made += 1
        conn.execute("update email_messages set status = 'read', processed_at = now() where id = %s", (eid,))
    except AINotConfigured as e:
        conn.execute("update email_messages set status = 'new', error = %s where id = %s", (str(e), eid))
        raise
    except Exception as e:  # keep the email; show the error, carry on with the rest
        conn.execute("update email_messages set status = 'error', error = %s, processed_at = now() where id = %s", (str(e)[:500], eid))
        return {"errors": 1}
    return {"read": 1, "inbox_items": made}


def run(conn, from_dir: str | None = None, days: int = 3) -> dict:
    totals: dict = {}
    def add(d):
        for k, v in d.items():
            totals[k] = totals.get(k, 0) + v
    if from_dir:
        for p in sorted(Path(from_dir).glob("*.eml")):
            add(process_message(conn, p.read_bytes(), f"folder:{Path(from_dir).name}"))
            conn.commit()
        return totals
    user, pw = os.environ.get("GMAIL_USER"), os.environ.get("GMAIL_APP_PASSWORD")
    if not user or not pw:
        return {"error": "Gmail isn't connected: set GMAIL_USER and GMAIL_APP_PASSWORD"}
    imap = imaplib.IMAP4_SSL(os.environ.get("IMAP_HOST", "imap.gmail.com"))
    try:
        imap.login(user, pw)
        imap.select("INBOX", readonly=True)
        since = (datetime.now() - timedelta(days=days)).strftime("%d-%b-%Y")
        typ, data = imap.uid("search", None, "SINCE", since)
        uids = data[0].split() if typ == "OK" and data and data[0] else []
        for uid in uids[-300:]:
            typ, msg_data = imap.uid("fetch", uid, "(BODY.PEEK[])")
            if typ != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                continue
            add(process_message(conn, msg_data[0][1], user))
            conn.commit()
    finally:
        try:
            imap.logout()
        except Exception:
            pass
    return totals


def read_document(conn, doc_id: int) -> dict:
    """“Read with AI” on an uploaded document."""
    d = conn.execute("select id, file_name, mime, stored_path, text_content from documents where id = %s", (doc_id,)).fetchone()
    if not d:
        return {"error": "document not found"}
    att = Attachment(name=d["file_name"], mime=d["mime"], data=Path(d["stored_path"]).read_bytes(), text=d["text_content"] or "")
    item = read_into_inbox(conn, source="upload", attachments=[att], email_id=None, document_id=doc_id)
    conn.commit()
    return {"inbox_item": item}


def dump(obj) -> str:
    return json.dumps(obj, default=str)
