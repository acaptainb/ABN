"""Searchable text for uploaded documents: the text layer of digital PDFs and text files at once (`extract`), and OCR of scans
and photos in the background worker (`run`). Pages are separated by a form feed, so search can say which page."""
from __future__ import annotations

from pathlib import Path

MAX_CHARS = 200_000


def extract(path: str, mime: str) -> str:
    p = Path(path)
    if mime == "application/pdf":
        from pypdf import PdfReader
        reader = PdfReader(str(p))
        parts = []
        for page in reader.pages[:200]:
            try:
                parts.append(page.extract_text() or "")
            except Exception:  # damaged page: leave it empty, so the page numbers stay right
                parts.append("")
        return "\f".join(parts)[:MAX_CHARS]
    if mime.startswith("text/"):
        return p.read_text(errors="replace")[:MAX_CHARS]
    return ""


def run(conn, doc_id: int | None = None) -> dict:
    rows = conn.execute(
        "select id, stored_path, mime from documents where (%s::bigint is null and text_extracted_at is null) or id = %s limit 100",
        (doc_id, doc_id)).fetchall()
    done = 0
    for r in rows:
        try:
            text = extract(r["stored_path"], r["mime"]).replace("\x00", "")
        except Exception:
            text = ""
        if len(text.strip()) < 40 and (r["mime"] == "application/pdf" or r["mime"].startswith("image/")):
            from . import ocr
            try:
                text = "\f".join(p.text for p in ocr.read(Path(r["stored_path"]).read_bytes(), r["mime"]).pages).replace("\x00", "")[:MAX_CHARS] or text
            except Exception:  # noqa: BLE001 — unreadable file: keep it, just not searchable
                pass
        conn.execute("update documents set text_content = coalesce(%s, text_content), text_extracted_at = now() where id = %s", (text if text.strip() else None, r["id"]))
        conn.commit()          # a slow scan shouldn't hold up (or lose) the ones already done
        done += 1
    return {"documents": done}
