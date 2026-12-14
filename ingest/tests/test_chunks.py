"""Document search: passages and page numbers, ranking, and who can see what. Uses made-up papers; nothing goes online."""
import io

import psycopg
import pytest

from ingest import chunks, doctext
from ingest.tests.test_db_0024 import db, pytestmark as needs_db  # noqa: F401 — fixture

needs_model = pytest.mark.skipif(not chunks.ready(), reason="search model not fetched (ingest/setup.sh)")

POLICY = """NORTHERN MUTUAL TRUCKING POLICY
SECTION 1 COVERAGE
The company covers cargo in the insured's care up to the limit of one hundred thousand dollars per occurrence.
\fSECTION 2 EXCLUSIONS
We do not pay for spoilage of frozen food when the refrigeration unit was not serviced in the last ninety days.
SECTION 3 CANCELLATION
Either party may end this agreement with thirty days written notice."""


def test_pages_sections_and_overlap():
    p = chunks.split(POLICY)
    assert [(x["page_no"], x["section_title"]) for x in p] == [(1, "NORTHERN MUTUAL TRUCKING POLICY"), (2, "SECTION 2 EXCLUSIONS")]
    long = "\f\f" + "\n".join(f"Line {i} talks about detention pay after two hours at the dock." for i in range(100))
    parts = chunks.split(long)
    assert {x["page_no"] for x in parts} == {3} and len(parts) > 4 and all(len(x["text"]) <= chunks.SIZE + chunks.OVERLAP for x in parts)
    got = "\n".join(x["text"] for x in parts)
    assert all(f"Line {i} " in got for i in range(100))                                  # nothing lost
    assert parts[0]["text"].splitlines()[-1] == parts[1]["text"].splitlines()[2]           # the end is repeated in the next one
    assert all(len(x["text"]) <= chunks.SIZE for x in chunks.split("word " * 2000)) and chunks.split(" \n\f ") == []


def test_headings():
    assert all(map(chunks.is_heading, ("SECTION 4 DETENTION", "Article IV Payment", "3.2 Claims and Damages", "RATE CONFIRMATION")))
    assert not any(map(chunks.is_heading, ("Dallas, TX 75201", "1234 5678 9012", "We pay in 30 days.", "2 pallets were short on arrival and the driver signed for them anyway today")))


def test_rank_fusion_and_number_spotting():
    assert chunks.fuse([(1, [1, 2, 3]), (1, [3, 2, 9])])[:2] == [3, 2]
    assert chunks.fuse([(2, [7]), (1, [1]), (1, [1])])[0] == 1 and chunks.fuse([(2, [7]), (1, [1, 7])])[0] == 7
    assert chunks.numbers_in("rate for DM00039 with MC-123456 in 2026, 5 stops") == ["dm00039", "mc123456"]


def test_blank_first_page_keeps_the_numbering(tmp_path):
    from pypdf import PdfReader, PdfWriter
    from reportlab.pdfgen.canvas import Canvas
    buf = io.BytesIO()
    c = Canvas(buf)
    c.drawString(50, 700, "Detention is paid after two hours")
    c.save()
    w = PdfWriter()
    w.add_blank_page(600, 800)
    w.add_page(PdfReader(io.BytesIO(buf.getvalue())).pages[0])
    w.write(tmp_path / "a.pdf")
    assert [x["page_no"] for x in chunks.split(doctext.extract(str(tmp_path / "a.pdf"), "application/pdf"))] == [2]


class Conn:
    def __init__(self, c): self.c = c
    def execute(self, *a): return self.c.execute(*a)
    def commit(self): pass


def add(db, title, text, category="company", **cols):  # noqa: F811
    cols = {"category": category, "doc_type": "other", "title": title, "file_name": "a.pdf", "mime": "application/pdf", "size_bytes": 1, "sha256": "x", "stored_path": "/none", "text_content": text, **cols}
    return db.v(f"insert into documents ({','.join(cols)}, text_extracted_at) values ({','.join(['%s'] * len(cols))}, now()) returning id", *cols.values())


def index(db):  # noqa: F811
    db.c.execute("select set_config('app.worker', '1', true)")
    r = chunks.run(Conn(db.c), 1000)
    db.c.execute("select set_config('app.worker', '', true)")
    return r


def be(db, user):  # noqa: F811
    db.c.execute("select set_config('app.user_id', %s, true)", (str(user),))


@needs_model
def test_finds_by_meaning_by_number_and_by_truck(db):  # noqa: F811
    pol = add(db, "T25 cargo policy", POLICY)
    rate = add(db, "T25 rate", "RATE CONFIRMATION\nLoad number: T25-77810\nTotal $2,450.00", truck_id=db.t1)
    add(db, "T25 repair", "REPAIR INVOICE\nReplaced front brake pads and rotors. Labor 3 hours.", truck_id=db.t2)
    assert index(db)["by_meaning"] is True and index(db)["documents"] == 0            # nothing to do the second time
    top = chunks.search(db.c, "is spoiled product covered if the reefer missed maintenance?")[0]
    assert (top["document_id"], top["page_no"], top["section_title"]) == (pol, 2, "SECTION 2 EXCLUSIONS")
    assert chunks.search(db.c, "what is the total on T25 77810 T2577810")[0]["document_id"] == rate
    assert {r["title"] for r in chunks.search(db.c, "total", truck="T24-1")} == {"T25 rate"}
    assert chunks.search(db.c, "   ") == [] and chunks.search(db.c, "&|!:* '") is not None      # odd characters don't break it
    db.c.execute("update documents set archived = true where id = %s", (pol,))
    assert pol not in {r.get("document_id") for r in chunks.search(db.c, "spoilage of frozen food")}


@needs_db
def test_word_search_works_without_the_model_and_catches_up_later(db, monkeypatch):  # noqa: F811
    d = add(db, "T25 notice", "Detention is billed at forty dollars per hour after the second hour.")
    real = chunks.ready
    monkeypatch.setattr(chunks, "ready", lambda: False)
    assert index(db)["by_meaning"] is False and index(db)["documents"] == 0
    assert chunks.search(db.c, "How is detention billed?")[0]["document_id"] == d
    monkeypatch.setattr(chunks, "ready", real)
    if real():
        assert index(db)["documents"] >= 1 and db.v("select bool_and(embedding is not null) from document_chunks where document_id = %s", d)


@needs_db
def test_new_text_replaces_old_passages(db):  # noqa: F811
    d = add(db, "T25 x", "Old wording about pallets")
    index(db)
    db.c.execute("update documents set text_content = 'New wording about lumpers', text_extracted_at = now() + interval '1 second' where id = %s", (d,))
    index(db)
    assert [r["text"] for r in db.q("select text from document_chunks where document_id = %s", d)] == ["New wording about lumpers"]


@needs_db
def test_passages_follow_the_documents_own_permissions(db):  # noqa: F811
    load = db.load(db.t1, db.anna, 100_000)
    own, other = add(db, "T25 mine", "zebra alpha", "load", load_id=load), add(db, "T25 secret", "zebra beta")
    index(db)
    role = db.v("insert into roles (key, name, perms) values ('t25_driver', 'T25 driver', '{portal.view}') returning id")
    drv = db.v("insert into users (email, name, password_hash, role_id, person_id) values ('t25@x.test', 'T25', 'x', %s, %s) returning id", role, db.anna)
    nobody = db.v("insert into users (email, name, password_hash, role_id) values ('t25b@x.test', 'T25b', 'x', (select id from roles where key = 't25_driver')) returning id")
    seen = lambda: {r.get("document_id") for r in chunks.search(db.c, "zebra") if r.get("document_id")}  # noqa: E731
    assert seen() >= {own, other}
    be(db, drv)
    assert seen() == {own} == {r["document_id"] for r in db.q("select document_id from document_chunks where source_kind = 'document'")}
    be(db, nobody)
    assert db.q("select 1 from document_chunks") == []
    db.c.execute("select set_config('app.user_id', '', true)")
    assert db.q("select 1 from document_chunks") == []


@needs_db
def test_only_the_worker_writes(db):  # noqa: F811
    d = add(db, "T25 w", "x")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        db.c.execute("insert into document_chunks (document_id, seq, page_no, text, text_at) values (%s, 0, 1, 'forged', now())", (d,))


@needs_db
def test_missing_file_does_not_erase_the_text(db):  # noqa: F811
    d = add(db, "T25 gone", "Still here")
    doctext.run(Conn(db.c), d)
    assert db.v("select text_content from documents where id = %s", d) == "Still here"


@needs_db
def test_emails_and_load_notes_index_and_follow_rls(db):  # noqa: F811
    l1 = db.load(db.t1, db.anna, 150_000)
    l2 = db.load(db.t2, db.bob, 180_000)
    em_id = db.v(
        "insert into email_messages (mailbox, message_id, from_addr, subject, body_text, status, processed_at) "
        "values ('ops@t24.test', '<m1@t24.test>', 'broker@example.com', 'Gate code Laredo 8842', 'Please use gate 4 for frozen berries at Laredo dock.', 'read', now()) returning id",
    )
    ev1 = db.v(
        "insert into load_events (load_id, kind, body, source) values (%s, 'note', 'Reefer pre-cool set to -10F for berry trailer.', 'dispatch') returning id",
        l1,
    )
    ev2 = db.v(
        "insert into load_events (load_id, kind, body, source) values (%s, 'note', 'Secret gate 9999 note for Bob truck only.', 'dispatch') returning id",
        l2,
    )
    res = index(db)
    assert res["emails"] >= 1 and res["load_notes"] >= 2

    em_hits = chunks.search(db.c, "Laredo frozen berries gate", source_kind="email")
    assert em_hits and em_hits[0]["source_kind"] == "email" and em_hits[0]["email_id"] == em_id

    note_hits = chunks.search(db.c, "pre-cool berry trailer", truck="T24-1", source_kind="load_note")
    assert note_hits and note_hits[0]["source_kind"] == "load_note" and note_hits[0]["load_event_id"] == ev1

    # Driver role sees only own load's notes, never another driver's notes and never office emails.
    role = db.v("insert into roles (key, name, perms) values ('t34_driver', 'T34 driver', '{portal.view}') returning id")
    drv = db.v("insert into users (email, name, password_hash, role_id, person_id) values ('t34@x.test', 'T34', 'x', %s, %s) returning id", role, db.anna)
    be(db, drv)
    assert chunks.search(db.c, "Laredo frozen berries gate", source_kind="email") == []
    assert em_id not in {r.get("email_id") for r in chunks.search(db.c, "Laredo frozen berries gate")}
    assert ev1 in {r.get("load_event_id") for r in chunks.search(db.c, "berry trailer pre-cool")}
    assert ev2 not in {r.get("load_event_id") for r in chunks.search(db.c, "Secret gate 9999")}
