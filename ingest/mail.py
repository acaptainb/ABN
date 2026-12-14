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
    try:
        text = part.get_content()
    except (LookupError, UnicodeDecodeError):
        raw = part.get_payload(decode=True)
        text = raw.decode("utf-8", "replace") if isinstance(raw, (bytes, bytearray)) else str(raw or "")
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


def save_file(org: int, data: bytes, ext: str) -> tuple[str, Path]:
    """Keep a document on the home server, named by its content. Returns (sha256, path)."""
    sha = hashlib.sha256(data).hexdigest()
    folder = ROOT / str(org) / sha[:2]
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{sha}{ext.lower()[:6]}"
    path.write_bytes(data)
    return sha, path


def _store_doc(conn, att: Attachment, email_id: int, category: str) -> int:
    org = conn.execute("select app.org_id() o").fetchone()["o"]
    sha, path = save_file(org, att.data, Path(att.name).suffix)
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

    # Save attachments now; the AI reads them later from the queue (one at a time on the local GPU).
    for att in atts:
        _store_doc(conn, att, eid, "load")
    conn.execute("update email_messages set status = 'queued', error = null where id = %s", (eid,))
    conn.execute("insert into ai_jobs (kind, priority, payload) values ('read_email', 5, jsonb_build_object('email_id', %s::bigint))", (eid,))
    return {"queued": 1}


DOC_TYPES = {
    "rate_confirmation": "rate_con",
    "load_tender": "rate_con",
    "bol": "bol",
    "pod": "pod",
    "invoice": "invoice",
    "lumper_receipt": "lumper",
    "remittance": "payment",
    "insurance": "insurance",
    "registration": "registration",
    "license": "license",
    "medical_card": "medical_card",
    "permit": "permit",
}
DOC_CATEGORIES = {
    "payment": "financial",
    "invoice": "financial",
    "insurance": "company",
    "registration": "truck",
    "permit": "truck",
    "license": "driver",
    "medical_card": "driver",
}


def _apply_doc_metadata(conn, doc_id: int, inbox_id: int, default_category: str | None = None) -> None:
    row = conn.execute("select doc_kind, suggestions->>'expires_on' as expires_on from ai_inbox where id = %s", (inbox_id,)).fetchone()
    if not row:
        return
    doc_type = DOC_TYPES.get(row["doc_kind"] or "", "other")
    cat = DOC_CATEGORIES.get(doc_type, default_category)
    if cat:
        conn.execute(
            "update documents set doc_type = %s, category = %s, expires_on = coalesce(expires_on, %s::date) where id = %s",
            (doc_type, cat, row["expires_on"], doc_id),
        )
    else:
        conn.execute(
            "update documents set doc_type = case when doc_type = 'other' then %s else doc_type end, expires_on = coalesce(expires_on, %s::date) where id = %s",
            (doc_type, row["expires_on"], doc_id),
        )


def read_email(conn, email_id: int) -> dict:
    """AI step for one saved email (run by the worker's queue): each attachment → an AI inbox item."""
    e = conn.execute("select id, from_name, from_addr, subject, body_text from email_messages where id = %s", (email_id,)).fetchone()
    if not e:
        return {"error": "email not found"}
    context = f"EMAIL BODY (from {e['from_name']} <{e['from_addr']}>, subject: {e['subject']}):\n{(e['body_text'] or '')[:8000]}"
    docs = conn.execute("select id, file_name, mime, stored_path, text_content from documents where email_id = %s order by id", (email_id,)).fetchall()
    made = 0
    try:
        if docs:
            for d in docs:
                a = Attachment(name=d["file_name"], mime=d["mime"], data=Path(d["stored_path"]).read_bytes(), text=d["text_content"] or "")
                kind_item = read_into_inbox(conn, source="email", attachments=[a], email_id=email_id, document_id=d["id"], context=context, sender=e["from_addr"])
                made += 1
                _apply_doc_metadata(conn, d["id"], kind_item, default_category="load")
        else:
            read_into_inbox(conn, source="email", attachments=[], email_id=email_id, document_id=None, context=context, sender=e["from_addr"])
            made += 1
        conn.execute("update email_messages set status = 'read', error = null, processed_at = now() where id = %s", (email_id,))
    except AINotConfigured as ex:
        conn.rollback()
        conn.execute("update email_messages set status = 'queued', error = %s where id = %s", (str(ex), email_id))
        conn.commit()
        raise
    except Exception as ex:  # keep the email; show the error; a person can press Retry
        conn.rollback()
        conn.execute("update email_messages set status = 'error', error = %s, processed_at = now() where id = %s", (str(ex)[:500], email_id))
        conn.commit()
        raise
    conn.commit()
    return {"inbox_items": made}


def _fetch_new(conn, imap, mailbox_label: str, state: dict, days: int) -> tuple[dict, dict]:
    """Only messages with a UID above the last one seen (reset when the server's UIDVALIDITY changes)."""
    totals: dict = {}
    imap.select("INBOX", readonly=True)
    uv = imap.response("UIDVALIDITY")[1]
    uidvalidity = int(uv[0]) if uv and uv[0] else None
    last = state.get("last_uid") or 0
    if state.get("uidvalidity") != uidvalidity:
        last = 0
    if last:
        typ, data = imap.uid("search", None, f"UID {last + 1}:*")
    else:
        typ, data = imap.uid("search", None, "SINCE", (datetime.now() - timedelta(days=days)).strftime("%d-%b-%Y"))
    uids = sorted(int(u) for u in (data[0].split() if typ == "OK" and data and data[0] else []) if int(u) > last)
    for uid in uids[:300]:
        typ, msg_data = imap.uid("fetch", str(uid), "(BODY.PEEK[])")
        if typ == "OK" and msg_data:
            raw_msg = next((item[1] for item in msg_data if isinstance(item, tuple) and len(item) >= 2), None)
            if raw_msg:
                for k, v in process_message(conn, raw_msg, mailbox_label).items():
                    totals[k] = totals.get(k, 0) + v
        last = uid
        conn.commit()
    return totals, {"uidvalidity": uidvalidity, "last_uid": last}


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
    boxes = conn.execute("select id, address, imap_host, uidvalidity, last_uid from mailboxes where active order by id").fetchall()
    if not boxes and os.environ.get("GMAIL_USER") and os.environ.get("GMAIL_APP_PASSWORD"):
        # older single-mailbox setup in web/.env.local → becomes this company's first mailbox
        conn.execute("insert into mailboxes (address, app_password) values (%s, %s) on conflict do nothing",
                     (os.environ["GMAIL_USER"], os.environ["GMAIL_APP_PASSWORD"]))
        conn.commit()
        boxes = conn.execute("select id, address, imap_host, uidvalidity, last_uid from mailboxes where active order by id").fetchall()
    if not boxes:
        return {"mailboxes": 0}
    for box in boxes:
        pw = conn.execute("select app.mailbox_secret(%s) p", (box["id"],)).fetchone()["p"]
        if not pw:
            continue
        try:
            imap = imaplib.IMAP4_SSL(box["imap_host"])
            try:
                imap.login(box["address"], pw)
                got, state = _fetch_new(conn, imap, box["address"], dict(box), days)
                add(got)
                conn.execute("update mailboxes set uidvalidity = %s, last_uid = %s, last_checked_at = now(), last_error = null where id = %s",
                             (state["uidvalidity"], state["last_uid"], box["id"]))
            finally:
                try:
                    imap.logout()
                except Exception:
                    pass
        except Exception as ex:  # noqa: BLE001 — one bad mailbox doesn't stop the others
            conn.rollback()
            conn.execute("update mailboxes set last_checked_at = now(), last_error = %s where id = %s", (f"{type(ex).__name__}: {ex}"[:300], box["id"]))
        conn.commit()
    return totals


def read_document(conn, doc_id: int) -> dict:
    """“Read with AI” on an uploaded document."""
    d = conn.execute("select id, file_name, mime, stored_path, text_content, source, doc_type from documents where id = %s", (doc_id,)).fetchone()
    if not d:
        return {"error": "document not found"}
    att = Attachment(name=d["file_name"], mime=d["mime"], data=Path(d["stored_path"]).read_bytes(), text=d["text_content"] or "")
    item = read_into_inbox(conn, source="telegram" if d["source"] == "telegram" else "upload", attachments=[att], email_id=None, document_id=doc_id)
    _apply_doc_metadata(conn, doc_id, item)
    conn.commit()
    return {"inbox_item": item}


def dump(obj) -> str:
    return json.dumps(obj, default=str)
