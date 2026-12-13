"""Document search: cut documents into passages, describe each with a small local model, and find the best ones for a question.

Three searches are combined: exact numbers (load, MC, VIN, policy), words, and meaning. Their rankings are merged with
Reciprocal Rank Fusion. The model (bge-small-en-v1.5, 67 MB, MIT) runs on the CPU and is fetched once by ingest/setup.sh;
after that nothing goes online. Without it, number and word search still work.

  python -m ingest.chunks          fetch the model
"""
from __future__ import annotations

import os
import re
import sys
from functools import lru_cache
from pathlib import Path

MODEL = "BAAI/bge-small-en-v1.5"
MODEL_DIR = Path(sys.prefix) / "models"
SIZE, OVERLAP = 1200, 200          # characters: about 300 tokens of prose, so dense tables stay under the model's 512
K = 60                             # the usual RRF constant
POOL = 40                          # how many each search contributes
PER_DOCUMENT = 3
HEADING = re.compile(r"^(?:(?:section|article|part|exhibit)\s+[\dIVXA-Z]+\b.*|\d{1,2}(?:\.\d{1,2})*[.)]?\s+[A-Z][^.]{2,70}|[A-Z][A-Z0-9 &/,'()-]{5,70}:?)$", re.I)


def is_heading(line: str) -> bool:
    if not HEADING.match(line) or len(line) > 80:
        return False
    words = re.findall(r"[A-Za-z]{3,}", line)
    numbered = re.match(r"(?i)(section|article|part|exhibit)\s|\d{1,2}(\.\d{1,2})*[.)]?\s+[A-Z]", line)
    return bool(words) and (line.upper() == line or bool(numbered)) and len(re.findall(r"\d", line)) <= 6


def split(text: str) -> list[dict]:
    """Text with form feeds between pages → [{page_no, section_title, text}]. A passage never crosses a page."""
    out, section = [], None
    for page_no, page in enumerate(text.split("\f"), 1):
        lines = []
        for raw in page.splitlines():
            line = re.sub(r"[ \t]{3,}", "  ", raw).strip()
            while len(line) > SIZE:                          # one endless line: cut at a space
                cut = line.rfind(" ", SIZE // 2, SIZE)
                cut = cut if cut > 0 else SIZE
                lines.append(line[:cut])
                line = line[cut:].strip()
            if line:
                lines.append(line)
        part: list[str] = []
        fresh = 0                                            # lines in `part` that aren't repeated from the previous passage
        title = section
        for line in lines:
            if is_heading(line):
                section = line.rstrip(":")[:80]
                if not fresh:
                    title = section
            if fresh and sum(map(len, part)) + len(part) + len(line) > SIZE:
                out.append({"page_no": page_no, "section_title": title, "text": "\n".join(part)})
                tail: list[str] = []
                while part and sum(map(len, tail)) + len(part[-1]) <= OVERLAP:
                    tail.insert(0, part.pop())
                part, fresh, title = tail, 0, section
            part.append(line)
            fresh += 1
        if fresh:
            out.append({"page_no": page_no, "section_title": title, "text": "\n".join(part)})
    return out


@lru_cache(maxsize=1)
def _model(online: bool = False):
    from fastembed import TextEmbedding
    return TextEmbedding(MODEL, cache_dir=str(MODEL_DIR), threads=int(os.environ.get("ABN_OCR_THREADS") or 2), local_files_only=not online)


def ready() -> bool:
    try:
        _model()
        return True
    except Exception:  # noqa: BLE001 — not fetched yet, or fastembed isn't installed
        return False


def _unit(vectors):
    import numpy as np
    m = np.asarray(list(vectors), dtype="<f4")
    return m / np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-9)


def run(conn, limit: int = 50) -> dict:
    """Worker job: (re)make passages for documents whose text is new, and add the model's description where it's missing."""
    with_model = ready()
    docs = conn.execute("""select d.id, d.title, d.text_content, d.text_extracted_at from documents d
                            where d.text_extracted_at is not null and d.text_content is not null and not d.archived
                              and not exists (select 1 from document_chunks c where c.document_id = d.id and c.text_at = d.text_extracted_at and (c.model = %s or not %s))
                            order by d.id desc limit %s""", (MODEL, with_model, limit)).fetchall()
    made = 0
    for d in docs:
        parts = split(d["text_content"]) or [{"page_no": 1, "section_title": None, "text": d["title"]}]
        vectors = _unit(_model().passage_embed(["\n".join(x for x in (d["title"], p["section_title"], p["text"]) if x) for p in parts])) if with_model else None
        conn.execute("delete from document_chunks where document_id = %s", (d["id"],))
        for i, p in enumerate(parts):
            conn.execute("insert into document_chunks (document_id, seq, page_no, section_title, text, embedding, model, text_at) values (%s,%s,%s,%s,%s,%s,%s,%s)",
                         (d["id"], i, p["page_no"], p["section_title"], p["text"], vectors[i].tobytes() if with_model else None, MODEL if with_model else None, d["text_extracted_at"]))
        conn.commit()
        made += len(parts)
    return {"documents": len(docs), "passages": made, "by_meaning": with_model}


def fuse(rankings: list[tuple[float, list[int]]]) -> list[int]:
    """Reciprocal Rank Fusion: [(weight, ids best first)] → ids best first."""
    score: dict[int, float] = {}
    for weight, ids in rankings:
        for rank, i in enumerate(ids, 1):
            score[i] = score.get(i, 0) + weight / (K + rank)
    return sorted(score, key=lambda i: (-score[i], i))


def numbers_in(query: str) -> list[str]:
    """Things like DM00039, MC-123456 or a VIN, without their punctuation. Plain years aren't identifiers."""
    found = (re.sub(r"[^A-Za-z0-9]", "", t).lower() for t in re.findall(r"[A-Za-z0-9][A-Za-z0-9/-]{3,}", query) if re.search(r"\d", t))
    return list(dict.fromkeys(t for t in found if len(t) >= 4 and not re.fullmatch(r"(19|20)\d\d", t)))[:8]


def search(conn, query: str, truck: str | None = None, person: str | None = None, limit: int = 6) -> list[dict]:
    """Runs as the person asking, so row security decides what can be found."""
    query = query.strip()[:500]
    if not query:
        return []
    scope = """from document_chunks c join documents d on d.id = c.document_id left join trucks t on t.id = d.truck_id left join people p on p.id = d.person_id
               where not d.archived and (%(truck)s::text is null or t.unit_no = %(truck)s)
                 and (%(person)s::text is null or strpos(lower(p.full_name), lower(%(person)s)) > 0)"""
    args = {"truck": truck, "person": person, "q": query, "pool": POOL, "model": MODEL}
    ids = lambda sql, **more: [r["id"] for r in conn.execute(sql, {**args, **more}).fetchall()]  # noqa: E731
    rankings = []
    if refs := numbers_in(query):
        rankings.append((2.0, ids(f"""select id from (select c.id, (select count(*) from unnest(%(refs)s::text[]) r
                                        where strpos(regexp_replace(lower(d.title || ' ' || c.text), '[^a-z0-9]', '', 'g'), r) > 0) hits {scope}) x
                                      where hits > 0 order by hits desc, id desc limit %(pool)s""", refs=refs)))
    # Words: order by how many of the question's words a passage has. One shared common word says little, so when the meaning
    # search is there too, at least half of the words must match (otherwise that one word would outrank a clear match in meaning).
    by_meaning = ready()
    rankings.append((1.0, ids(f"""with w as (select tsvector_to_array(to_tsvector('english', %(q)s)) words)
                                  select id from (select c.id, c.tsv, (select count(*) from w, unnest(w.words) x where x = any(tsvector_to_array(c.tsv))) hits {scope}
                                                     and c.tsv @@ replace(plainto_tsquery('english', %(q)s)::text, '&', '|')::tsquery) x, w
                                   where hits >= %(share)s * cardinality(w.words)
                                   order by hits desc, ts_rank_cd(x.tsv, replace(plainto_tsquery('english', %(q)s)::text, '&', '|')::tsquery, 1) desc, id desc limit %(pool)s""",
                              share=0.5 if by_meaning else 0)))
    if by_meaning:
        import numpy as np
        rows = conn.execute(f"select c.id, c.embedding {scope} and c.model = %(model)s", args).fetchall()
        if rows:
            near = np.frombuffer(b"".join(r["embedding"] for r in rows), dtype="<f4").reshape(len(rows), -1) @ _unit(_model().query_embed(query))[0]
            rankings.append((1.0, [rows[i]["id"] for i in np.argsort(-near, kind="stable")[:POOL]]))
    best = fuse(rankings)
    found = {r["id"]: r for r in conn.execute("""select c.id, d.id document_id, d.title, d.doc_type, d.expires_on, c.page_no, c.section_title, c.text, d.mime,
                                                        t.unit_no, p.full_name, coalesce(l.load_number, l.trip_id) load_number
                                                   from document_chunks c join documents d on d.id = c.document_id left join trucks t on t.id = d.truck_id
                                                   left join people p on p.id = d.person_id left join loads l on l.id = d.load_id where c.id = any(%s)""", (best,)).fetchall()}
    out, per = [], {}
    for i in best:
        r = found[i]
        if per.get(r["document_id"], 0) < PER_DOCUMENT and len(out) < limit:
            per[r["document_id"]] = per.get(r["document_id"], 0) + 1
            out.append({k: v for k, v in r.items() if k != "id" and v is not None})
    return out


if __name__ == "__main__":
    MODEL_DIR.mkdir(exist_ok=True)
    _model(online=True)
    print("document search model ready")
