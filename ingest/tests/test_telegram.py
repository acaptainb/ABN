"""The Telegram bot: real aiogram dispatcher and real database rules, with a pretend Telegram server. Everything is rolled back."""
import asyncio
import io
import itertools
import random
from datetime import datetime, timedelta, timezone

import pytest

pytest.importorskip("aiogram")
from aiogram import Bot
from aiogram.client.session.base import BaseSession
from aiogram.exceptions import TelegramForbiddenError
from aiogram.methods import AnswerCallbackQuery, EditMessageText, GetFile, LeaveChat, SendMessage
from aiogram.types import Chat, File, Message, Update, User

from ingest import bench_ocr, mail, telegram_bot as tb
from ingest.tests.test_db_0024 import db, pytestmark as needs_db  # noqa: F401 — fixture

DRIVER, OFFICE, STRANGER = 9001, 9002, 9003
ids = itertools.count(1)


class FakeTelegram(BaseSession):
    """Records what the bot sends; hands out files by file_id."""

    def __init__(self):
        super().__init__()
        self.sent, self.files, self.blocked = [], {}, set()

    async def make_request(self, bot, method, timeout=None):
        self.sent.append(method)
        if isinstance(method, GetFile):
            return File(file_id=method.file_id, file_unique_id=method.file_id, file_path=method.file_id)
        if isinstance(method, SendMessage):
            if method.chat_id in self.blocked:
                raise TelegramForbiddenError(method=method, message="bot was blocked by the user")
            return Message(message_id=next(ids), date=datetime.now(timezone.utc), chat=Chat(id=method.chat_id, type="private"), text=method.text)
        return True

    async def stream_content(self, url, headers=None, timeout=30, chunk_size=65536, raise_for_status=True):
        yield self.files[url.rsplit("/", 1)[-1]]

    async def close(self):
        pass

    def texts(self, kind=(SendMessage, EditMessageText)):
        return [m.text for m in self.sent if isinstance(m, kind)]

    def buttons(self):
        m = next(m for m in reversed(self.sent) if getattr(m, "reply_markup", None) and m.reply_markup.inline_keyboard)
        return {b.text: b.callback_data for row in m.reply_markup.inline_keyboard for b in row}


class TestDb(tb.Db):
    """Same calls, inside the test's own transaction."""
    __test__ = False

    def __init__(self, conn):
        self.conn = conn

    def _call(self, sql, args):
        with self.conn.transaction():
            return self.conn.execute(sql, args).fetchall()


class Phone:
    def __init__(self, fleet, tmp, monkeypatch):
        monkeypatch.setattr(mail, "ROOT", tmp)
        self.f, self.tg = fleet, FakeTelegram()
        self.app = tb.App(TestDb(fleet.c), Bot("42:TEST", session=self.tg), album_wait=0.05, single_wait=0.05)
        self.dp = tb.make_dispatcher(self.app)
        fleet.c.execute("select set_config('app.worker', '1', true)")

    async def _feed(self, update):
        await self.dp.feed_update(self.app.bot, update)
        while self.app.collector.timers:
            await asyncio.gather(*self.app.collector.timers.values(), return_exceptions=True)

    def send(self, *parts, chat=DRIVER, chat_type="private", group=None):
        """Texts, or bytes as photos, as separate messages."""
        async def go():
            for p in parts:
                d = dict(message_id=next(ids), date=datetime.now(timezone.utc), chat={"id": chat if chat_type == "private" else -100, "type": chat_type},
                         from_user=User(id=chat, is_bot=False, first_name="Test"), media_group_id=group)
                if isinstance(p, bytes):
                    fid = f"f{next(ids)}"
                    self.tg.files[fid] = p
                    d["photo"] = [{"file_id": fid, "file_unique_id": fid, "width": 1, "height": 1}]
                else:
                    d["text"] = p
                    if p.startswith("/"):
                        d["entities"] = [{"type": "bot_command", "offset": 0, "length": len(p.split()[0])}]
                await self.dp.feed_update(self.app.bot, Update(update_id=next(ids), message=Message.model_validate(d)))
            while self.app.collector.timers:
                await asyncio.gather(*self.app.collector.timers.values())
        self.tg.sent.clear()
        asyncio.run(go())
        return self.tg.texts()

    def tap(self, data, chat=DRIVER):
        self.tg.sent.clear()
        u = Update.model_validate({"update_id": next(ids), "callback_query": {"id": "1", "chat_instance": "1", "data": data,
                                   "from": {"id": chat, "is_bot": False, "first_name": "Test"},
                                   "message": {"message_id": next(ids), "date": 1, "chat": {"id": chat, "type": "private"}, "text": "x"}}})
        asyncio.run(self._feed(u))
        return [m.text for m in self.tg.sent if isinstance(m, AnswerCallbackQuery)]

    def link(self, person=None, chat=DRIVER):
        code = self.f.v("select code from app.create_telegram_code(%s)", person)
        return self.send(code, chat=chat)

    def outbox(self):
        self.tg.sent.clear()
        asyncio.run(self.app.send_waiting())
        return {m.chat_id: m.text for m in self.tg.sent if isinstance(m, SendMessage)}


@pytest.fixture
def phone(db, tmp_path, monkeypatch):  # noqa: F811
    return Phone(db, tmp_path, monkeypatch)


def add_load(f, number="T25-1", person=None, status="dispatched", arrived=None, appt=None):
    # Company day, not the database calendar: after midnight Eastern, Chicago can still be yesterday.
    today = f.v("select (now() at time zone app.org_tz())::date")
    load = f.v("""insert into loads (entity_id, truck_id, person_id, load_number, pu_date, source, dispatch_status, revenue_cents, status, reefer_temp_f)
                  values (%s,%s,%s,%s,%s,'dispatch',%s,245000,'completed',-10) returning id""", f.ent, f.t1, person or f.anna, number, today, status)
    stops = [f.v("insert into load_stops (load_id, seq, kind, facility, city, state, appt_start, arrived_at) values (%s,%s,%s,%s,%s,%s,%s,%s) returning id",
                 load, i, k, fac, c, s, a, arr) for i, k, fac, c, s, a, arr in
             ((1, "pickup", "Prairie Cold", "Joliet", "IL", appt or "2026-12-14T14:00Z", arrived), (2, "delivery", "Lone Star DC", "Dallas", "TX", None, None))]
    return load, stops


def photo(kind="bol", condition="photo"):
    doc = next(d for d in bench_ocr._docs() if d["kind"] == kind)
    return bench_ocr.make(doc, condition, random.Random(3))[0]


# ───────────── no database needed ─────────────
def test_photo_check():
    from PIL import Image
    assert tb.check_photo(photo()) is None and tb.check_photo(photo(condition="blurry")) == "blurry"
    for size, color, want in (((500, 400), "white", "too_small"), ((1200, 900), (20, 20, 20), "dark"), ((1200, 900), "white", "bright")):
        out = io.BytesIO()
        Image.new("RGB", size, color).save(out, "JPEG")
        assert tb.check_photo(out.getvalue()) == want


def test_stitch_makes_one_readable_pdf():
    from pypdf import PdfReader
    from ingest import ocr
    pdf = tb.stitch([photo("bol"), photo("lumper_receipt")])
    assert len(PdfReader(io.BytesIO(pdf)).pages) == 2 and len(pdf) < 2_000_000
    assert "77120934" in ocr.read(pdf, "application/pdf").text


def test_every_text_has_both_languages_and_the_same_blanks():
    import string
    blanks = lambda s: {f for _, f, _, _ in string.Formatter().parse(s) if f}  # noqa: E731
    for key, words in tb.T.items():
        assert words["tg"] and words["en"] and blanks(words["tg"]) == blanks(words["en"]), key
    assert all(len(tb.DocCb(doc=10**12, kind=k, ask=1).pack()) <= 64 for k in tb.DOCS)


# ───────────── with the database ─────────────
def test_strangers_get_nothing(phone):
    f = phone.f
    add_load(f)
    for msg in ("hi", "/load", photo()):
        assert "6-digit code" in phone.send(msg, chat=STRANGER)[0]
    assert "wrong or expired" in phone.send("000000", chat=STRANGER)[0]
    assert f.v("select count(*) from documents where source = 'telegram' and created_at > now() - interval '1 minute'") == 0


def test_five_wrong_codes_block_the_chat(phone):
    real = phone.f.v("select code from app.create_telegram_code(%s)", phone.f.anna)
    wrong = "111111" if real != "111111" else "222222"
    for _ in range(5):
        phone.send(wrong, chat=STRANGER)
    assert "15 minutes" in phone.send(real, chat=STRANGER)[0]


def test_groups_are_ignored_and_left(phone):
    phone.link(phone.f.anna)
    assert phone.send("/load", "hello", photo(), chat_type="supergroup") == [] and phone.tg.sent == []
    member = {"user": {"id": 42, "is_bot": True, "first_name": "bot"}}
    asyncio.run(phone._feed(Update.model_validate({"update_id": 1, "my_chat_member": {
        "chat": {"id": -100, "type": "group", "title": "g"}, "from": {"id": DRIVER, "is_bot": False, "first_name": "x"}, "date": 1,
        "old_chat_member": {**member, "status": "left"}, "new_chat_member": {**member, "status": "member"}}})))
    assert [m.chat_id for m in phone.tg.sent if isinstance(m, LeaveChat)] == [-100]


def test_driver_links_sees_load_without_money_and_taps_stops(phone):
    f = phone.f
    load, (pu, _) = add_load(f)
    _, (other_stop, _) = add_load(f, "T25-OTHER", person=f.bob)
    f.c.execute("update loads set truck_id = %s where load_number = 'T25-OTHER'", (f.t2,))
    assert "T24 Anna" in phone.link(f.anna)[0]
    phone.tap(tb.LangCb(lang="en").pack())
    cards = phone.send("/load")
    assert len(cards) == 1 and "T25-1" in cards[0] and "-10°F" in cards[0] and "12/14 08:00" in cards[0]       # Joliet time
    assert "2,450" not in cards[0] and "2450" not in cards[0]
    arrive = next(v for k, v in phone.tg.buttons().items() if "Arrived" in k)
    assert phone.tap(arrive) == ["📍 Arrival saved"]
    assert phone.tap(arrive) == ["Already saved"]
    row = f.q("select s.arrival_source, l.dispatch_status from load_stops s join loads l on l.id = s.load_id where s.id = %s", pu)[0]
    assert row == {"arrival_source": "telegram", "dispatch_status": "at_pickup"}
    assert "went wrong" in phone.tap(tb.StopCb(stop=other_stop, which="arrived").pack())[0]      # someone else's load
    assert f.v("select arrived_at from load_stops where id = %s", other_stop) is None
    phone.send("Gate is closed")
    note = f.q("select body, source from load_events where load_id = %s and kind = 'note'", load)
    assert note == [{"body": "Gate is closed", "source": "telegram"}]
    assert f.v("select count(*) from notifications where kind = 'driver_message' and body = 'Gate is closed'") >= 1


def test_album_becomes_one_document_and_is_queued_for_the_ai(phone):
    f = phone.f
    load, _ = add_load(f)
    phone.link(f.anna)
    out = phone.send(photo("bol"), photo("lumper_receipt"), group="album1")
    assert len(out) == 1 and "T25-1" in out[0]
    d = f.q("select * from documents where telegram_link_id is not null and load_id = %s", load)
    assert len(d) == 1 and d[0]["mime"] == "application/pdf" and d[0]["doc_type"] == "other" and d[0]["person_id"] == f.anna
    assert f.q("select kind, status, created_by from ai_jobs where payload = jsonb_build_object('document_id', %s::bigint)", d[0]["id"]) == [
        {"kind": "read_doc", "status": "queued", "created_by": None}]
    phone.tap(next(v for k, v in phone.tg.buttons().items() if "POD" in k))
    assert f.v("select doc_type from documents where id = %s", d[0]["id"]) == "pod"
    assert f.v("select count(*) from notifications where title = 'Driver sent pod · load T25-1'") >= 1
    # another driver can't relabel it
    phone.link(f.bob, chat=STRANGER)
    phone.tap(tb.DocCb(doc=d[0]["id"], kind="receipt").pack(), chat=STRANGER)
    assert f.v("select doc_type from documents where id = %s", d[0]["id"]) == "pod"


def test_blurry_photo_is_returned_until_the_driver_insists(phone):
    f = phone.f
    load, _ = add_load(f)
    phone.link(f.anna)
    out = phone.send(photo(condition="blurry"))
    assert "blurry" in out[0] and "норавшан" in out[0]
    assert f.v("select count(*) from documents where load_id = %s", load) == 0
    keep = next(iter(phone.tg.buttons().values()))
    phone.tap(keep)
    assert f.v("select count(*) from documents where load_id = %s", load) == 1
    phone.tap(keep)                                               # pressed twice
    assert f.v("select count(*) from documents where load_id = %s", load) == 1


def test_detention_watchdog(phone):
    f = phone.f
    now = datetime.now(timezone.utc)
    phone.link(f.anna)
    _, (pu, _) = add_load(f, arrived=now - timedelta(minutes=100), appt=now - timedelta(minutes=100))
    assert not any("Prairie Cold" in x and "⏱" in x for x in phone.outbox().values())        # 1 h 40 min: too early
    f.c.execute("update load_stops set arrived_at = %s, appt_start = %s where id = %s", (now - timedelta(minutes=106),) * 2 + (pu,))
    assert "Prairie Cold" in phone.outbox()[DRIVER]
    assert DRIVER not in phone.outbox()                                                       # once only
    assert f.v("select count(*) from notifications where dedupe_key = %s", f"detsoon:{pu}") >= 1
    # two hours early: the clock starts at the appointment
    _, (pu2, _) = add_load(f, "T25-2", arrived=now - timedelta(minutes=110), appt=now + timedelta(minutes=10))
    f.c.execute("select app.telegram_fill_outbox()")
    assert f.v("select count(*) from notifications where dedupe_key = %s", f"detsoon:{pu2}") == 0


def test_money_news_goes_only_to_owner_or_finance(phone):
    f = phone.f
    phone.link(chat=OFFICE)                                        # the owner links their own chat
    role = f.v("insert into roles (key, name, perms) values ('t25', 'T25 dispatcher', '{dispatch.view,alerts.view,dashboard.view}') returning id")
    f.c.execute("reset role")
    clerk = f.v("insert into users (org_id, name, email, password_hash, role_id) values (app.org_id(), 'T25 Clerk', 't25@example.test', 'x', %s) returning id", role)
    f.c.execute("insert into telegram_links (org_id, user_id, chat_id, linked_at) values (app.org_id(), %s, %s, now() - interval '1 hour')", (clerk, STRANGER))
    f.c.execute("update telegram_links set linked_at = now() - interval '1 hour' where chat_id = %s", (OFFICE,))
    for kind, title in (("alerts", "3 new alerts today"), ("late_risk", "Truck 1 will be late")):
        f.c.execute("""insert into notifications (org_id, user_id, kind, title, severity, dedupe_key, created_at)
                       select app.org_id(), u, %s, %s, 'high', 't25' || %s, now() - interval '5 minutes' from unnest(%s::bigint[]) u""", (kind, title, kind, [f.owner, clerk]))
    f.c.execute("set local role abn_app")
    phone.tg.sent.clear()
    asyncio.run(phone.app.send_waiting())
    got = lambda chat: " ".join(m.text for m in phone.tg.sent if isinstance(m, SendMessage) and m.chat_id == chat)  # noqa: E731
    assert "3 new alerts" in got(OFFICE) and "will be late" in got(OFFICE)
    assert "will be late" in got(STRANGER) and "alerts" not in got(STRANGER)


def test_leaving_or_blocking_ends_access(phone):
    f = phone.f
    add_load(f)
    phone.link(f.anna)
    f.c.execute("update people set active = false where id = %s", (f.anna,))
    assert "6-digit code" in phone.send("/load")[0]
    f.c.execute("update people set active = true where id = %s", (f.anna,))
    assert "T25-1" in phone.send("/load")[0]
    f.c.execute("reset role")
    f.c.execute("update telegram_links set linked_at = now() - interval '1 hour' where chat_id = %s", (DRIVER,))
    f.c.execute("set local role abn_app")
    assert "New load" in phone.outbox()[DRIVER] or "Бори нав" in phone.tg.texts()[0]
    add_load(f, "T25-3")
    phone.tg.blocked.add(DRIVER)
    phone.outbox()                                                 # the new-load message bounces
    assert f.v("select count(*) from telegram_links where active and chat_id = %s", DRIVER) == 0


def test_bot_functions_need_the_worker(phone):
    import psycopg
    f = phone.f
    f.c.execute("select set_config('app.worker', '', true)")
    for sql in ("select app.telegram_me(1)", "select * from app.telegram_take()", "select app.telegram_save_doc(1,null,'a','b',1,'c','d')",
                "select app.stop_tap(1,1,1,1,'arrived',null,null,'telegram')", "select * from telegram_outbox"):
        with pytest.raises(psycopg.Error), f.c.transaction():
            f.c.execute(sql)


def company_hour(f, hour):
    """Makes it this hour of the day for the company, whatever time the test runs."""
    off = (hour - datetime.now(timezone.utc).hour + 12) % 24 - 12
    f.c.execute("insert into settings (key, value) values ('timezone', %s) on conflict (org_id, key) do update set value = excluded.value", (f'"Etc/GMT{-off:+d}"',))


def as_admin(f, sql, *a):
    f.c.execute("reset role")
    f.c.execute(sql, a)
    f.c.execute("set local role abn_app")


def test_driver_is_asked_for_the_pod(phone):
    f = phone.f
    phone.link(f.anna)
    load, _ = add_load(f, "T42-1", status="delivered")
    as_admin(f, "update loads set delivered_at = now() - interval '20 minutes' where id = %s", load)
    company_hour(f, 12)
    assert DRIVER not in phone.outbox()                                         # still at the dock
    as_admin(f, "update loads set delivered_at = now() - interval '2 hours' where id = %s", load)
    company_hour(f, 23)
    assert DRIVER not in phone.outbox()                                         # drivers sleep
    company_hour(f, 12)
    assert "T42-1" in phone.outbox()[DRIVER] and DRIVER not in phone.outbox()   # once
    as_admin(f, "update loads set delivered_at = now() - interval '20 hours' where id = %s", load)
    assert DRIVER not in phone.outbox()                                         # the first one was just now
    as_admin(f, "update telegram_outbox set created_at = now() - interval '18 hours' where dedupe_key = 'pod:' || %s", load)
    second = phone.outbox()[DRIVER]
    assert "T42-1" in second and DRIVER not in phone.outbox()


def test_no_pod_reminder_once_the_paper_is_there(phone):
    f = phone.f
    phone.link(f.anna)
    company_hour(f, 12)
    load, _ = add_load(f, "T42-2", status="delivered")
    as_admin(f, "update loads set delivered_at = now() - interval '2 hours' where id = %s", load)
    f.c.execute("select app.telegram_pod_reminders()")                          # waiting to be sent…
    f.c.execute("""insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id)
                   values ('load', 'pod', 'p', 'p.jpg', 'image/jpeg', 1, 'x', 'x', %s)""", (load,))
    assert DRIVER not in phone.outbox()                                         # …and the photo came in first


# ───────────── groups ─────────────
GROUP = -1009990001


def in_group(phone, who, text=None, photo=None, kind="message", mid=None, **kw):
    """One update from a group, as Telegram sends it."""
    m = {"message_id": mid or next(ids), "date": datetime.now(timezone.utc), "chat": {"id": GROUP, "type": "supergroup", "title": "ABN drivers"},
         "from_user": User(id=who, is_bot=False, first_name="Anna", last_name="T", username="anna24"), **kw}
    if photo:
        phone.tg.files["grp"] = photo
        m |= {"photo": [{"file_id": "grp", "file_unique_id": "grp", "width": 1, "height": 1}], "caption": text}
    elif text:
        m["text"] = text
    phone.tg.sent.clear()
    asyncio.run(phone._feed(Update(update_id=next(ids), **{kind: Message.model_validate(m)})))
    return phone.tg.texts()


def added(phone, by, status="member"):
    user = {"id": 42, "is_bot": True, "first_name": "ABN"}
    phone.tg.sent.clear()
    asyncio.run(phone._feed(Update.model_validate({"update_id": next(ids), "my_chat_member": {
        "chat": {"id": GROUP, "type": "supergroup", "title": "ABN drivers"}, "from": {"id": by, "is_bot": False, "first_name": "X"}, "date": 1,
        "old_chat_member": {"status": "left", "user": user}, "new_chat_member": {"status": status, "user": user} if status != "kicked" else {"status": "kicked", "user": user, "until_date": 0}}})))
    return phone.tg.texts(), any(isinstance(m, LeaveChat) for m in phone.tg.sent)


@needs_db
def test_only_the_owner_connects_a_group(phone):
    f = phone.f
    f.without_chat()
    phone.link(f.anna)
    for who in (STRANGER, DRIVER):                                                            # a driver can't connect a group either
        texts, left = added(phone, who)
        assert left and "isn't connected" in texts[0]
    assert in_group(phone, DRIVER, "hello everybody") == [] and f.v("select count(*) from telegram_messages") == 0
    phone.link(chat=OFFICE)                                                                   # the owner's own Telegram
    texts, left = added(phone, OFFICE)
    assert not left and len(texts) == 1 and "are saved" in texts[0]
    assert added(phone, OFFICE) == ([], False)                                                # made an admin later: says it only once
    added(phone, OFFICE, "kicked")
    assert in_group(phone, DRIVER, "after") == [] and f.v("select count(*) from telegram_messages") == 0


@needs_db
def test_listens_without_a_word(phone):
    f = phone.f
    f.without_chat()
    phone.link(f.anna)
    phone.link(chat=OFFICE)
    added(phone, OFFICE)
    load, _ = add_load(f)
    assert in_group(phone, DRIVER, "Шина таркид", mid=501) == []
    assert in_group(phone, DRIVER, "BOL", photo=photo("bol"), mid=502) == []
    in_group(phone, 777, "/load", mid=503)                                                    # commands aren't answered in a group
    assert phone.tg.texts() == []
    in_group(phone, DRIVER, "Шина таркид, I-80", kind="edited_message", mid=501, edit_date=5)
    in_group(phone, DRIVER, "Шина таркид, I-80", kind="edited_message", mid=501, edit_date=6)
    m = {r["message_id"]: r for r in f.q("select m.*, s.person_id, s.confirmed from telegram_messages m join telegram_senders s on s.id = m.sender")}
    assert m[501]["text"] == "Шина таркид" and [e["text"] for e in m[501]["edits"]] == ["Шина таркид, I-80"] and m[501]["source"] == "bot"
    assert m[501]["person_id"] == f.anna and m[501]["confirmed"] and not m[503]["confirmed"]   # she linked her Telegram: no guess needed
    assert m[502]["media"] == "photo" and m[502]["stored_path"].endswith(".jpg") and m[502]["text"] == "BOL"
    from ingest import telegram_brain, telegram_history
    telegram_history.link(f.c)
    assert f.v("select load_id from telegram_messages where message_id = 501") == load
    f.c.commit = lambda: None
    telegram_brain.papers(f.c)
    assert f.v("select doc_type from documents d join telegram_messages m on m.document_id = d.id where m.message_id = 502") == "bol"
    assert f.v("select count(*) from ai_jobs where kind = 'read_doc' and priority = 4 and status = 'queued'") == 1      # new paper: straight to the AI inbox
    f.c.execute("""insert into telegram_facts (message, context, kind, summary, quote, happened_at, truck_id, proposed) select id, array[id], 'breakdown', 'Tire blew on I-80', 'Шина таркид', sent_at, truck_id, '{}'
                     from telegram_messages where message_id = 501""")
    assert "not checked" in f.v("select title from notifications where kind = 'telegram'")
    in_group(phone, DRIVER, migrate_to_chat_id=GROUP - 1)
    assert f.v("select chat_id from telegram_chats") == GROUP - 1
