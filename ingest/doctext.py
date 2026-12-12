"""Pull searchable text out of uploaded documents (PDF text layer; plain text/CSV).
Scanned PDFs and photos have no text layer — the AI document reader handles those later."""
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
            except Exception:  # damaged page: skip it, keep the rest
                continue
        return "\n".join(parts)[:MAX_CHARS]
    if mime.startswith("text/"):
        return p.read_text(errors="replace")[:MAX_CHARS]
    return ""


def run(conn, doc_id: int | None = None) -> dict:
    rows = conn.execute(
        "select id, stored_path, mime from documents where (%s::bigint is null and text_extracted_at is null) or id = %s limit 500",
        (doc_id, doc_id)).fetchall()
    done = 0
    for r in rows:
        try:
            text = extract(r["stored_path"], r["mime"]).replace("\x00", "")
        except Exception:
            text = ""
        conn.execute("update documents set text_content = nullif(%s, ''), text_extracted_at = now() where id = %s", (text.strip(), r["id"]))
        done += 1
    conn.commit()
    return {"documents": done}
