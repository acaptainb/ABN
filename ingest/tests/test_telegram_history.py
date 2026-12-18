"""The old group chat and what the AI finds in it. All people and messages are invented. Database part rolled back; see test_db_0024."""
import json
import zipfile
from datetime import date, datetime, timedelta, timezone

import pytest

from ingest import telegram_brain as tb, telegram_history as th
from ingest.tests.test_db_0024 import D, db, pytestmark as needs_db  # noqa: F401

NOON = datetime(2031, 3, 10, 18, 0, tzinfo=timezone.utc)          # 1 pm in Chicago on the test company's day


class Conn:
    """The test's connection, without its commits."""
    def __init__(self, c): self.c = c
    def execute(self, *a): return self.c.execute(*a)
    def commit(self): pass
    def rollback(self): pass


def msg(i, text, who=1, at=0, **kw):
    t = NOON + timedelta(minutes=at)
    return {"id": i, "type": "message", "date": f"{t:%Y-%m-%dT%H:%M:%S}", "date_unixtime": str(int(t.timestamp())), "from": {1: "Т24 Анна", 2: "Dispatch Olim", 3: "Somebody"}[who], "from_id": f"user{9000 + who}", "text": text, **kw}


def export(folder, messages, **chat):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "result.json").write_text(json.dumps({"name": "ABN drivers", "type": "private_supergroup", "id": 777, "messages": messages, **chat}, ensure_ascii=False), encoding="utf-8")
    return folder


# ───────────── no database needed ─────────────
def test_text_media_and_service_messages():
    p = th.parse(msg(5, ["Truck ", {"type": "bold", "text": "104"}, " шина таркид"]))
    assert p["text"] == "Truck 104 шина таркид" and p["from_id"] == 9001 and p["sent_at"] == NOON
    assert th.parse({"id": 1, "type": "service", "action": "invite_members"}) is None and th.parse(msg(6, "")) is None
    left_out = th.parse(msg(7, "", photo="(File not included. Change data exporting settings to download.)"))
    assert left_out["media"] == "photo" and left_out["path"] is None
    assert th.parse(msg(8, "", media_type="voice_message", file="voice/a.ogg"))["media"] == "voice"
    assert th.parse(msg(9, "", location_information={"latitude": 41.5, "longitude": -88.1}))["lat"] == 41.5
    assert th.parse({**msg(10, "post"), "from_id": "channel55"})["from_id"] is None


def test_wrong_files_are_explained(tmp_path):
    for make, says in ((lambda d: (d / "messages.html").write_text("x"), "HTML"), (lambda d: None, "no result.json"),
                       (lambda d: (d / "result.json").write_text('{"messages": ['), "damaged"), (lambda d: export(d, [], type="personal_chat"), "no group chat")):
        d = tmp_path / says.replace(" ", "")
        d.mkdir()
        make(d)
        with pytest.raises(th.NotAnExport, match=says):
            th.chats_in(th.open_export(d, tmp_path / "w"))


def test_zip_and_full_export(tmp_path):
    src = export(tmp_path / "ChatExport" / "in", [msg(1, "hi")])
    with zipfile.ZipFile(tmp_path / "e.zip", "w") as z:
        z.write(src / "result.json", "ChatExport_2031/result.json")
        z.writestr("../../outside.txt", "no")
    folder = th.open_export(tmp_path / "e.zip", tmp_path / "work" / "open")
    assert th.chats_in(folder)[0]["id"] == 777 and not (tmp_path / "outside.txt").exists()
    (src / "result.json").write_text(json.dumps({"chats": {"list": [{"type": "personal_chat", "id": 1, "messages": []}, {"type": "private_group", "id": 5, "name": "G", "messages": [msg(1, "x")]}]}}), encoding="utf-8")
    chats = th.chats_in(src)
    assert [th.bot_id(c) for c in chats] == [-5] and th.bot_id({"type": "private_supergroup", "id": 777}) == -100777


@pytest.mark.parametrize("telegram,person", [("Фирдавс", 1), ("Firdavs R.", 1), ("Фирдавс Рахимов", 1), ("Хуршед Алиев", 2), ("khurshed", 2), ("Маркус", 4), ("Jamshed", None), ("🚚", None), ("Ali", None)])
def test_name_guess(telegram, person):
    people = [{"id": 1, "full_name": "Firdavs Rahimov", "aliases": []}, {"id": 2, "full_name": "Khurshed Aliyev", "aliases": ["H. Aliev"]}, {"id": 3, "full_name": "Parviz Karimov", "aliases": None},
              {"id": 4, "full_name": "Marcus Grant", "aliases": []}, {"id": 5, "full_name": "Mark Price", "aliases": []}]
    assert th.guess_person(telegram, people) == person


def test_two_drivers_with_the_same_first_name_are_not_guessed():
    assert th.guess_person("Фирдавс", [{"id": 1, "full_name": "Firdavs Rahimov", "aliases": []}, {"id": 2, "full_name": "Firdavs Nazarov", "aliases": []}]) is None


def talk(*texts, gap=1):
    return [{"id": i, "text": t, "sent_at": NOON + timedelta(minutes=i * gap), "who": "Anna", "truck_id": 10, "load_id": 20, "person_id": 30, "ignored": False, "media": None, "role": "driver", "unit_no": "104", "load_ref": None}
            for i, t in enumerate(texts, 1)]


def test_conversations():
    assert [len(c) for c in tb.conversations(talk("a", "b", "c"))] == [3] and [len(c) for c in tb.conversations(talk("a", "b", gap=30))] == [1, 1]
    assert max(len(c) for c in tb.conversations(talk(*["word"] * 50))) == tb.MAX_MESSAGES
    assert not tb.worth_reading("ok 👍") and not tb.worth_reading(None) and tb.worth_reading("шина таркид дар роҳ") and tb.worth_reading("fuel 500")


def fact(**kw):
    return {"message": 1, "quote": "шина таркид, $450", "kind": "repair_cost", "summary": "Tire blew, $450", "amount_usd": 450, "truck": None, **kw}


def test_only_what_is_written_survives():
    t, units = talk("Шина  таркид, $450 доданд", "truck 080 ҳам вайрон"), {"104": 10, "80": 11}
    row, checks = tb.check(fact(), t, units)
    assert (row["message"], row["amount_cents"], row["truck_id"], row["load_id"], row["person_id"]) == (1, 45_000, 10, 20, 30) and all(c["ok"] for c in checks)
    assert tb.check(fact(message=2), t, units)[0]["message"] == 1                         # right quote, wrong number
    assert tb.check(fact(quote="the tire blew"), t, units) == (None, [])                  # translated, so not a quote
    assert tb.check(fact(quote=""), t, units) == (None, []) and tb.check(fact(kind="gossip"), t, units) == (None, [])
    row, checks = tb.check(fact(amount_usd=4500), t, units)
    assert row["amount_cents"] is None and any(not c["ok"] for c in checks)
    row, _ = tb.check(fact(message=2, quote="truck 080 ҳам вайрон", kind="breakdown", amount_usd=None, truck="Truck 080"), t, units)
    assert (row["truck_id"], row["load_id"]) == (11, None)                                # another truck: not the sender's load
    row, checks = tb.check(fact(truck="80"), t, units)
    assert row["truck_id"] == 10 and any(c["name"] == "Truck" and not c["ok"] for c in checks)


def test_a_price_belongs_to_the_truck_being_talked_about():
    t = talk("truck 080 шинааш таркид", "сервис $385 гуфт")
    t[0] |= {"truck_id": 11, "link_reason": "truck named in the message"}
    t[1] |= {"link_reason": "the driver's load that day"}
    row, _ = tb.check(fact(message=2, quote="сервис $385 гуфт", amount_usd=385), t, {"80": 11, "104": 10})
    assert (row["truck_id"], row["load_id"]) == (11, None)
    t[1]["link_reason"] = "truck named in the message"                                     # two trucks in one conversation: each message its own
    assert tb.check(fact(message=2, quote="сервис $385 гуфт", amount_usd=385), t, {})[0]["truck_id"] == 10


def test_summaries_must_be_english():
    assert tb.english("Driver Markus hit a pole at the parking lot.") and tb.english("Oil change $420") and not tb.english("Маркус просит отпуск с 20 по 25 декабря")
    assert not tb.english("Olim degan kishi treyler depozit uchun pul oldi") and th.romanize("Маркус Ҷӯраев") == "Markus Juraev"


def test_similar_messages_in_any_language():
    ex = [{"text": "Шина таркид дар I-80"}, {"text": "Аванс 500 лозим"}, {"text": "Loaded, leaving now"}]
    assert tb.most_similar("шинаи мо таркид", ex, 1) == [ex[0]] and tb.most_similar("500 аванс мешавад?", ex, 1) == [ex[1]] and tb.most_similar("xyz", ex) == []


@pytest.mark.parametrize("text,kind", [("BILL OF LADING shipper Acme Foods consignee Lone Star DC pieces 24 pallets weight 42000 lbs seal 88", "bol"), ("STOP I 80 EAST", None),
                                       ("CAT SCALE steer axle 11800 drive axle 33900 trailer 33100 gross weight 78800 ticket 5512", "scale"), ("", None)])
def test_paper_or_just_a_photo(text, kind):
    assert tb.paper_type(text) == kind


# ───────────── with the database ─────────────
@pytest.fixture
def chat(db, tmp_path, monkeypatch):  # noqa: F811
    from ingest import mail
    db.without_chat()
    monkeypatch.setattr(mail, "ROOT", tmp_path / "store")
    (tmp_path / "ex" / "photos").mkdir(parents=True)
    (tmp_path / "ex" / "photos" / "1.jpg").write_bytes(b"jpeg")
    (tmp_path / "secret.jpg").write_bytes(b"secret")
    export(tmp_path / "ex", [msg(1, "Салом ҳама"), msg(2, "Шина таркид, $450 доданд", at=1), msg(3, "", at=2, photo="photos/1.jpg"), msg(4, "", at=3, photo="../secret.jpg"),
                             msg(5, "load AB12345 delivered", who=2, at=200), msg(6, "truck T24-2 late", who=3, at=400)])
    db.load_a = db.load(db.t1, db.anna, 100_000)
    db.load_b = db.load(db.t2, db.bob, 120_000, load_number="AB-12345")
    db.conn, db.folder = Conn(db.c), tmp_path / "ex"
    return db


def got(db, col):  # noqa: F811
    return {r["message_id"]: r[col] for r in db.q(f"select message_id, {col} from telegram_messages order by message_id")}


@needs_db
def test_import_twice_and_links(chat):
    seen = th.run(chat.conn, chat.folder, "preview")["chats"][0]
    assert (seen["messages"], seen["new"], seen["people"], seen["files"]) == (6, 6, 3, 2) and got(chat, "id") == {}
    done = th.run(chat.conn, chat.folder, "commit")["chats"][0]
    assert done["files_missing"] == 1 and got(chat, "stored_path")[3] and not got(chat, "stored_path")[4]      # never a file from outside the export
    assert th.run(chat.conn, chat.folder, "commit")["chats"][0]["new"] == 0
    who = {r["name"]: r for r in chat.q("select * from telegram_senders")}
    assert who["Т24 Анна"]["person_id"] == chat.anna and not who["Т24 Анна"]["confirmed"]
    assert got(chat, "load_id") == {1: None, 2: None, 3: None, 4: None, 5: chat.load_b, 6: None} and got(chat, "truck_id")[6] == chat.t2      # a guessed name links nothing yet
    chat.c.execute("update telegram_senders set confirmed = true where id = %s", (who["Т24 Анна"]["id"],))
    th.link(chat.conn)
    assert got(chat, "load_id")[2] == chat.load_a and got(chat, "link_reason")[2] == "the driver's load that day"
    assert "permission denied" in chat.fails("update telegram_messages set text = 'x'") and "permission denied" in chat.fails("delete from telegram_messages")


@needs_db
def test_reading_judging_and_learning(chat, monkeypatch):
    th.run(chat.conn, chat.folder, "commit")
    chat.c.execute("select set_config('app.worker', '1', true)")
    asked = []
    monkeypatch.setattr(tb, "structured", lambda s, p, sc, a: (asked.append(p) or {"facts": [fact(message=2), fact(message=1, quote="invented"), fact(message=2, kind="breakdown", amount_usd=None, summary="Tire blew")]}, "ollama", "m"))
    ids = [i for m, i in got(chat, "id").items() if m <= 4]
    assert tb.read(chat.conn, ids) == {"facts": 2, "dropped": 1, "messages": 4}
    assert "[2] Mon 2031-03-10 13:01 T24 Anna: Шина таркид" in asked[0] and "judged" not in asked[0]
    assert tb.read(chat.conn, ids)["facts"] == 0                                            # read again: nothing twice
    f = {r["kind"]: r["id"] for r in chat.q("select id, kind from telegram_facts")}
    chat.c.execute("update telegram_facts set status = 'approved', load_id = %s, summary = 'Trailer tire blew, $450', corrected = true where id = %s", (chat.load_a, f["repair_cost"]))
    chat.c.execute("update telegram_facts set status = 'rejected' where id = %s", (f["breakdown"],))
    assert chat.v("select reviewed_by from telegram_facts where id = %s", f["repair_cost"]) == chat.owner
    assert chat.v("select body from load_events where load_id = %s and source = 'telegram'", chat.load_a) == "Trailer tire blew, $450 (from Telegram)"
    chat.c.execute("insert into telegram_words (word, meaning) values ('таркид', 'burst'), ('зимистон', 'winter')")
    learned = tb.lessons(chat.conn, "боз шина таркид")
    assert "таркид = burst" in learned and "зимистон" not in learned and "Trailer tire blew, $450" in learned and "wrongly noted as breakdown" in learned
    out = chat.folder / "train.jsonl"
    assert tb.training_file(chat.conn, out)["examples"] == 1
    sample = json.loads(json.loads(out.read_text())["messages"][2]["content"])
    assert sample == {"facts": [{"message": 2, "quote": "шина таркид, $450", "kind": "repair_cost", "summary": "Trailer tire blew, $450", "amount_usd": 450.0, "truck": None}]}
    from ingest import chunks
    hit = chunks.search(chat.conn, "AB12345 таркид tire blew", source_kind="telegram")
    assert hit and "In English: Tire blew, $450" in hit[0]["text"]


@needs_db
def test_queue_skips_small_talk_and_waits_when_the_ai_is_off(chat, monkeypatch):
    export(chat.folder, [msg(1, "ok"), msg(2, "👍", at=1), msg(3, "Шина таркид дар роҳ", at=100)], id=778)
    th.run(chat.conn, chat.folder, "commit")
    chat.c.execute("update telegram_messages set read_at = now() where chat <> (select id from telegram_chats where chat_id = -100778)")
    monkeypatch.delenv("OLLAMA_MODEL", raising=False)
    monkeypatch.delenv("ABN_AI_PROVIDER", raising=False)
    assert tb.enqueue(chat.conn) == {}
    monkeypatch.setenv("OLLAMA_MODEL", "x")
    monkeypatch.setattr(tb, "ROWS", tb.ROWS.replace("m.sent_at,", "m.sent_at - interval '5 years' sent_at,", 1))          # the test's day lies ahead
    monkeypatch.setattr(tb, "QUIET", timedelta(days=-3650))
    assert tb.enqueue(chat.conn) == {"conversations": 1, "nothing_to_read": 1}
    assert tb.enqueue(chat.conn) == {"conversations": 0, "nothing_to_read": 0}                                          # already waiting
    chat.c.execute("update ai_jobs set status = 'error', finished_at = now()")
    assert tb.enqueue(chat.conn) == {}


@needs_db
def test_papers_among_the_photos(chat, monkeypatch):
    from ingest import ocr
    from ingest.tests.test_telegram import photo
    th.run(chat.conn, chat.folder, "commit")
    p = chat.folder / "bol.jpg"
    p.write_bytes(photo("bol"))
    chat.c.execute("update telegram_messages set stored_path = %s, sha256 = 'bolsha' where message_id = 3", (str(p),))
    assert tb.papers(chat.conn) == {"papers": 1} and tb.papers(chat.conn) == {"papers": 0}
    d = chat.q("select d.* from documents d join telegram_messages m on m.document_id = d.id")[0]
    assert (d["doc_type"], d["category"], d["source"], d["load_id"]) == ("bol", "company", "telegram", None) and "TB-55012" in d["text_content"] and ocr
    chat.c.execute("update telegram_senders set confirmed = true where person_id = %s", (chat.anna,))
    th.link(chat.conn)
    assert chat.v("select load_id from documents where id = %s", d["id"]) == chat.load_a and date(2031, 3, 10) == D
