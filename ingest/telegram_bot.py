"""Telegram bot for drivers (Tajik or English) and short urgent messages for the office.

  python -m ingest telegram       run it alone; the background worker also runs it whenever TELEGRAM_BOT_TOKEN is set

  Link       the app shows a 6-digit code (15 min); the driver sends it here. Five wrong codes block that chat for 15 min.
  Papers     photos, albums or PDFs → checked for blur/darkness at once → one PDF → saved → the local AI reads it
  Stops      Arrived / Left buttons, same rules as the driver portal
  Messages   any text goes to dispatch on the current load
  Sends      announcements from the office (with an "I read it" button), new load, detention watchdog (15 min before free time ends), urgent office notifications; money only to owner/finance
  Groups     added by someone who linked their own Telegram and may change the settings in ABN: the bot says once that messages are saved,
             then only listens (telegram_history.py and telegram_brain.py do the rest). It leaves every other group.

It asks Telegram for messages (long polling), so nothing on this server is open to the internet. What a chat may do is decided
in the database (0025_telegram_bot.sql), not here.
"""
from __future__ import annotations

import asyncio
import io
import itertools
import json
import os
import re
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime

from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.exceptions import TelegramForbiddenError, TelegramRetryAfter, TelegramUnauthorizedError
from aiogram.filters import Command, CommandStart
from aiogram.filters.callback_data import CallbackData
from aiogram.types import CallbackQuery, ChatMemberUpdated, InlineKeyboardMarkup, Message
from aiogram.utils.keyboard import InlineKeyboardBuilder

from .timezones import tz_for

ALBUM_WAIT = 3.5           # seconds after the last photo of an album
SINGLE_WAIT = 8.0          # loose photos: wait for more pages sent one by one
MIN_SIDE = 800             # longest side in pixels; smaller is unreadable
DARK, BRIGHT = 55, 250     # average brightness 0–255
PAGE_SIDE = 1600
MAX_PAGES = 20
MAX_FILE = 20 * 1024 * 1024     # what Telegram lets a bot download


def log(msg: str) -> None:
    print(f"{datetime.now():%Y-%m-%d %H:%M:%S} [telegram] {msg}", file=sys.stderr, flush=True)


# ───────────── words ─────────────
T = {
    "hello_unlinked": {"tg": "Салом! Рамзи 6-рақамаро аз барномаи ABN ба ин ҷо нависед.", "en": "Hello! Send the 6-digit code from the ABN app here."},
    "linked": {"tg": "✅ Пайваст шуд, {name}. Акси ҳуҷҷатҳоро ба ин ҷо фиристед.", "en": "✅ Linked, {name}. Send photos of your papers here."},
    "bad_code": {"tg": "Рамз нодуруст ё кӯҳна аст. Аз барнома рамзи нав гиред.", "en": "That code is wrong or expired. Get a new one in the app."},
    "blocked": {"tg": "Хеле зиёд кӯшиш шуд. Баъди 15 дақиқа боз санҷед.", "en": "Too many tries. Try again in 15 minutes."},
    "unlinked": {"tg": "Пайваст бекор шуд.", "en": "This chat is no longer linked."},
    "help": {"tg": "📷 Акси ҳуҷҷатро фиристед\n🚚 /load — бори ҷорӣ\n🌐 /language — забон\n✍️ Паёми шумо ба диспетчер меравад",
             "en": "📷 Send a photo of a paper\n🚚 /load — current load\n🌐 /language — language\n✍️ Any text goes to dispatch"},
    "office_help": {"tg": "Хабарҳои фаврӣ ба ин ҷо меоянд. Акс ё PDF фиристед — он ба AI Inbox меравад.",
                    "en": "Urgent notices come here. Send a photo or PDF and it goes to the AI inbox."},
    "language": {"tg": "Забонро интихоб кунед", "en": "Choose a language"},
    "language_set": {"tg": "Забон: тоҷикӣ", "en": "Language: English"},
    "no_load": {"tg": "Ҳоло бори фаъол нест.", "en": "No active load right now."},
    "too_small": {"tg": "акс хеле хурд аст", "en": "the photo is too small"},
    "dark": {"tg": "акс торик аст", "en": "the photo is too dark"},
    "bright": {"tg": "акс аз ҳад равшан аст", "en": "the photo is too bright"},
    "blurry": {"tg": "акс норавшан аст", "en": "the photo is blurry"},
    "retake": {"tg": "⚠️ Саҳифаи {page}: {why}. Лутфан аз нав акс гиред.", "en": "⚠️ Page {page}: {why}. Please take it again."},
    "expired": {"tg": "Ин акс дигар нест. Лутфан аз нав фиристед.", "en": "That photo is gone. Please send it again."},
    "saved": {"tg": "✅ Қабул шуд ({pages} саҳ.){load}\nИн чӣ ҳуҷҷат аст?", "en": "✅ Received ({pages} page(s)){load}\nWhat is it?"},
    "for_load": {"tg": " · бори {ref}", "en": " · load {ref}"},
    "which_load": {"tg": "Барои кадом бор?", "en": "Which load is it for?"},
    "thanks": {"tg": "👍 Раҳмат. Нигоҳ дошта шуд: {what}", "en": "👍 Thank you. Saved: {what}"},
    "bad_file": {"tg": "Лутфан акс ё PDF (то 20 MB) фиристед.", "en": "Please send a photo or a PDF (up to 20 MB)."},
    "sent_dispatch": {"tg": "✉️ Ба диспетчер фиристода шуд (бори {ref}).", "en": "✉️ Sent to dispatch (load {ref})."},
    "error": {"tg": "Хатогӣ шуд. Лутфан аз нав кӯшиш кунед.", "en": "Something went wrong. Please try again."},
    "arrived_ok": {"tg": "📍 Расидан сабт шуд", "en": "📍 Arrival saved"},
    "departed_ok": {"tg": "🚚 Рафтан сабт шуд", "en": "🚚 Departure saved"},
    "already": {"tg": "Аллакай сабт шудааст", "en": "Already saved"},
    "pod_needed": {"tg": "📄 Бори {ref} расонида шуд. Лутфан акси BOL/POD-и имзошударо ба ин ҷо фиристед.",
                   "en": "📄 Load {ref} is delivered. Please send a photo of the signed BOL/POD here."},
    "pod_again": {"tg": "📄 Барои бори {ref} ҳанӯз BOL/POD-и имзошуда нест. Бе он ҳисобнома фиристодан мумкин нест. Лутфан аксашро фиристед.",
                  "en": "📄 We still have no signed BOL/POD for load {ref}. Without it the load can't be invoiced. Please send a photo."},
    "off_approved": {"tg": "✅ Рӯзҳои истироҳат тасдиқ шуданд: {days}", "en": "✅ Your days off are approved: {days}"},
    "off_declined": {"tg": "❌ Рӯзҳои истироҳат тасдиқ нашуданд: {days}", "en": "❌ Your days off were not approved: {days}"},
    "off_cancelled": {"tg": "Рӯзҳои истироҳат бекор шуданд: {days}", "en": "Your days off were cancelled: {days}"},
    "group_hello": {"tg": "📋 Салом! Аз ҳоло паёмҳо ва аксҳои ин гурӯҳ дар барномаи ширкат (ABN) нигоҳ дошта мешаванд, то диспетчер чизи муҳимро аз даст надиҳад. Онҳоро танҳо диспетчер ва роҳбарият мебинанд.",
                    "en": "📋 Hello! From now on, messages and photos in this group are saved in the company's program (ABN), so dispatch doesn't miss anything important. Only dispatch and management can see them."},
    "group_unknown": {"tg": "Ин гурӯҳ ба ABN пайваст нест. Аввал роҳбар бояд Telegram-и худро дар ABN пайваст кунад, баъд маро илова кунад.",
                      "en": "This group isn't connected to ABN. The owner has to link their own Telegram in ABN first, and then add me."},
    "confirm": {"tg": "Лутфан хонед ва тугмаро пахш кунед.", "en": "Please read this and tap the button."},
    "confirmed": {"tg": "✅ Раҳмат", "en": "✅ Thank you"},
    "withdrawn": {"tg": "Ин хабар бекор шудааст.", "en": "This message was withdrawn."},
    "new_load": {"tg": "🆕 Бори нав", "en": "🆕 New load"},
    "detention": {"tg": "⏱ Вақти ройгон дар {place} баъди 15 дақиқа тамом мешавад (бори {ref}).\nЛутфан дар BOL вақти омадан ва рафтанро нависонед ва имзо гиред. Агар рафта бошед, тугмаро пахш кунед.",
                  "en": "⏱ Free time at {place} ends in 15 minutes (load {ref}).\nAsk them to write and sign your in and out times on the BOL. If you already left, tap the button."},
    "detention_over": {"tg": "⏱ Вақти ройгон дар {place} тамом шуд (бори {ref}).\nЛутфан дар BOL вақти омадан ва рафтанро нависонед ва имзо гиред. Агар рафта бошед, тугмаро пахш кунед.",
                       "en": "⏱ Free time at {place} is over (load {ref}).\nAsk them to write and sign your in and out times on the BOL. If you already left, tap the button."},
}
KINDS = {"pickup": {"tg": "Боргирӣ", "en": "Pickup"}, "delivery": {"tg": "Борфарорӣ", "en": "Delivery"}, "stop": {"tg": "Истгоҳ", "en": "Stop"}}
# Buttons always carry both languages, so a button means the same to everyone looking at the phone
DOCS = {"bol": "📄 BOL · Борнома", "pod": "✍️ POD · Бо имзо", "lumper": "💵 Lumper · Борфаророн", "scale": "⚖️ Scale · Тарозу",
        "receipt": "🧾 Receipt · Чек", "other": "📎 Other · Дигар"}


def t(key: str, lang: str, **kw) -> str:
    return T[key][lang if lang in ("tg", "en") else "tg"].format(**kw)


class DocCb(CallbackData, prefix="d"):
    doc: int
    kind: str          # a DOCS key
    ask: int = 0       # 1: ask which load afterwards


class LoadCb(CallbackData, prefix="l"):
    doc: int
    load: int


class StopCb(CallbackData, prefix="s"):
    stop: int
    which: str


class ReadCb(CallbackData, prefix="a"):
    ann: int


class LangCb(CallbackData, prefix="g"):
    lang: str


class KeepCb(CallbackData, prefix="k"):
    batch: int


# ───────────── photos ─────────────
def photo_problem(img) -> str | None:
    """The instant check on the CPU: is it worth keeping?"""
    from .ocr import BLURRY, quality
    if max(img.size) < MIN_SIDE:
        return "too_small"
    blur, light = quality(img)
    return "dark" if light < DARK else "bright" if light > BRIGHT else "blurry" if blur < BLURRY else None


def check_photo(data: bytes) -> str | None:
    from .ocr import load_image
    return photo_problem(load_image(data))


def stitch(photos: list[bytes]) -> bytes:
    """Pages → one PDF, each page upright and at most 1600 px."""
    from .ocr import load_image
    pages = []
    for p in photos[:MAX_PAGES]:
        img = load_image(p)
        img.thumbnail((PAGE_SIDE, PAGE_SIDE))
        pages.append(img)
    out = io.BytesIO()
    pages[0].save(out, "PDF", save_all=True, append_images=pages[1:], resolution=150, quality=85)
    return out.getvalue()


class Collector:
    """Groups photos that arrive as separate messages: one album, or pages sent one after another."""

    def __init__(self, done):
        self.done = done                     # async (chat_id, [(message_id, bytes)])
        self.items: dict[tuple, list] = {}
        self.timers: dict[tuple, asyncio.Task] = {}

    def add(self, chat: int, group: str | None, message_id: int, data: bytes, wait: float) -> None:
        key = (chat, group)
        self.items.setdefault(key, []).append((message_id, data))
        if key in self.timers:
            self.timers[key].cancel()
        self.timers[key] = asyncio.create_task(self._later(key, wait))

    async def _later(self, key: tuple, wait: float) -> None:
        await asyncio.sleep(wait)
        self.timers.pop(key, None)           # from here on a late photo starts a new paper
        await self.done(key[0], sorted(self.items.pop(key)))


# ───────────── database (worker connection; every call names the chat) ─────────────
class Db:
    def __init__(self, url: str | None = None):
        self.url = url or os.environ["DATABASE_URL"]

    def _call(self, sql: str, args: tuple):
        import psycopg
        from psycopg.rows import dict_row
        with psycopg.connect(self.url, row_factory=dict_row) as c:
            c.execute("select set_config('app.worker', '1', false)")
            return c.execute(sql, args).fetchall()

    async def rows(self, sql: str, *args) -> list[dict]:
        return await asyncio.to_thread(self._call, sql, args)

    async def one(self, sql: str, *args):
        r = await self.rows(sql, *args)
        return next(iter(r[0].values())) if r else None

    async def me(self, chat: int) -> dict | None:
        return await self.one("select app.telegram_me(%s)", chat)


def said(e: Exception) -> str:
    """The first line of a database message, for the log."""
    return f"{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}"


# ───────────── what to show ─────────────
def when(value: str | None, state: str | None, lang: str) -> str:
    """Appointment in the stop's own local time: 12/14 08:00 CST."""
    return f"{datetime.fromisoformat(value).astimezone(tz_for(state)):%m/%d %H:%M %Z}" if value else ""


def next_stop(load: dict) -> dict | None:
    return next((s for s in load["stops"] if not s["departed_at"]), None)


def current_load(me: dict) -> dict | None:
    """The load being worked on: one with an arrival already, else the next pickup; else the last one delivered without a POD."""
    live = [x for x in me["loads"] if x["open"]]
    if live:
        first = lambda x: min((s["appt_start"] for s in x["stops"] if s["appt_start"]), default="9")  # noqa: E731
        return next((x for x in live if any(s["arrived_at"] for s in x["stops"])), None) or min(live, key=first)
    return next((x for x in me["loads"] if not x["has_pod"]), None)


def stop_buttons(stop: dict) -> InlineKeyboardMarkup:
    b = InlineKeyboardBuilder()
    if stop["arrived_at"]:
        b.button(text="🚚 Left · Рафтам", callback_data=StopCb(stop=stop["id"], which="departed"))
    else:
        b.button(text="📍 Arrived · Расидам", callback_data=StopCb(stop=stop["id"], which="arrived"))
    return b.as_markup()


def load_card(load: dict, lang: str) -> tuple[str, InlineKeyboardMarkup | None]:
    lines = [f"🚚 {load['ref']}" + (f" · Truck {load['truck']}" if load["truck"] else "")]
    if load["reefer_temp_f"] is not None:
        lines.append(f"❄️ {load['reefer_temp_f']}°F" + (f" · {load['reefer_mode']}" if load["reefer_mode"] else ""))
    for s in load["stops"]:
        mark = "✅" if s["departed_at"] else "📍" if s["arrived_at"] else "▫️"
        place = ", ".join(x for x in (s["facility"], s["address"], s["city"], s["state"]) if x)
        lines.append(f"{mark} {KINDS[s['kind']][lang]}: {place}" + (f"\n     🕐 {when(s['appt_start'], s['state'], lang)}" if s["appt_start"] else ""))
    s = next_stop(load) if load["open"] else None
    return "\n".join(lines), stop_buttons(s) if s else None


def load_buttons(doc: int, loads: list[dict]) -> InlineKeyboardMarkup:
    b = InlineKeyboardBuilder()
    for x in loads:
        ends = [s["city"] for s in x["stops"] if s["city"]]
        b.button(text=f"{x['ref']}" + (f" · {ends[0]} → {ends[-1]}" if ends else ""), callback_data=LoadCb(doc=doc, load=x["id"]))
    return b.adjust(1).as_markup()


# ───────────── the bot ─────────────
@dataclass
class App:
    db: Db
    bot: Bot | None = None
    album_wait: float = ALBUM_WAIT
    single_wait: float = SINGLE_WAIT
    kept: dict[int, tuple] = field(default_factory=dict)      # photos turned down, in case the driver says "send anyway"
    ids: itertools.count = field(default_factory=lambda: itertools.count(int(time.time())))
    collector: Collector | None = None

    def __post_init__(self):
        self.collector = Collector(self.photos_ready)

    # papers ------------------------------------------------------------
    async def photos_ready(self, chat: int, items: list[tuple[int, bytes]]) -> None:
        lang = "tg"
        try:
            me = await self.db.me(chat)
            if not me:
                return
            lang = me["language"]
            photos = [d for _, d in items]
            problems = [(i, p) for i, p in enumerate([await asyncio.to_thread(check_photo, d) for d in photos], 1) if p]
            if problems:
                batch = next(self.ids)
                self.kept = {k: v for k, v in self.kept.items() if v[2] > time.monotonic() - 1800}
                self.kept[batch] = (chat, photos, time.monotonic())
                b = InlineKeyboardBuilder()
                b.button(text="➡️ Send anyway · Ҳамин тавр фирист", callback_data=KeepCb(batch=batch))
                other = "en" if lang == "tg" else "tg"
                text = "\n".join(t("retake", x, page=i, why=t(p, x)) for i, p in problems for x in (lang, other))
                await self.bot.send_message(chat, text, reply_to_message_id=items[problems[0][0] - 1][0], reply_markup=b.as_markup())
                return
            await self.save_photos(me, chat, photos)
        except Exception as e:  # noqa: BLE001 — always tell the driver, never fail silently
            log(f"photo failed: {said(e)}")
            try:
                await self.bot.send_message(chat, t("error", lang))
            except Exception:  # noqa: BLE001
                pass

    async def save_photos(self, me: dict, chat: int, photos: list[bytes]) -> None:
        if len(photos) == 1:
            await self.save(me, chat, photos[0], "image/jpeg", f"telegram-{datetime.now():%Y%m%d-%H%M%S}.jpg", 1)
        else:
            pdf = await asyncio.to_thread(stitch, photos)
            await self.save(me, chat, pdf, "application/pdf", f"telegram-{datetime.now():%Y%m%d-%H%M%S}.pdf", min(len(photos), MAX_PAGES))

    async def save(self, me: dict, chat: int, data: bytes, mime: str, name: str, pages: int) -> None:
        """Saved at once under the most likely load, so nothing is lost if no button is ever pressed."""
        from .mail import save_file
        load = current_load(me)
        sha, path = await asyncio.to_thread(save_file, me["org_id"], data, os.path.splitext(name)[1])
        doc = await self.db.one("select app.telegram_save_doc(%s,%s,%s,%s,%s,%s,%s)", chat, load["id"] if load else None, name, mime, len(data), sha, str(path))
        b = InlineKeyboardBuilder()
        for kind, label in DOCS.items():
            b.button(text=label, callback_data=DocCb(doc=doc, kind=kind, ask=int(len(me["loads"]) > 1)))
        lang = me["language"]
        await self.bot.send_message(chat, t("saved", lang, pages=pages, load=t("for_load", lang, ref=load["ref"]) if load else ""),
                                    reply_markup=b.adjust(2).as_markup())

    # messages we start -------------------------------------------------
    async def outgoing(self, m: dict) -> tuple[str, InlineKeyboardMarkup | None] | None:
        lang = m["language"]
        if m["kind"] == "detention":
            d = m["data"]
            over = datetime.now().astimezone() >= datetime.fromisoformat(d["since"]).astimezone() + _hours(d["free_hours"])
            text = t("detention_over" if over else "detention", lang, ref=d["ref"], place=d["facility"] or f"{d['city']}, {d['state']}")
            return text, stop_buttons({"id": d["stop_id"], "arrived_at": d["since"]})
        if m["kind"] == "pod_needed":
            d, me = m["data"], await self.db.me(m["chat_id"])
            if any(x["id"] == d["load_id"] and x["has_pod"] for x in (me or {"loads": []})["loads"]):
                return None                    # it came in while this was waiting
            return t("pod_again" if d["again"] else "pod_needed", lang, ref=d["ref"]), None
        if m["kind"] == "load_assigned":
            me = await self.db.me(m["chat_id"])
            load = next((x for x in (me or {"loads": []})["loads"] if x["id"] == m["data"]["load_id"]), None)
            if not load:                       # reassigned in the meantime
                return None
            text, buttons = load_card(load, lang)
            return f"{t('new_load', lang)}\n{text}", buttons
        if m["kind"] == "time_off":
            a, b = (datetime.fromisoformat(m["data"][k]) for k in ("from", "to"))
            days = f"{a:%d.%m}" if a == b else f"{a:%d.%m} – {b:%d.%m}"
            return t(f"off_{m['data']['status']}", lang, days=f"{a:%b} {a.day}" + (f" – {b:%b} {b.day}" if b != a else "") if lang == "en" else days) + (f"\n{m['body']}" if m["body"] else ""), None
        if m["kind"] == "announcement":
            text, buttons = f"📢 {m['title']}\n\n{m['body']}", None
            if m["data"]["confirm"]:
                text += f"\n\n{t('confirm', lang)}"
                buttons = InlineKeyboardBuilder().button(text="✅ I read it · Хондам", callback_data=ReadCb(ann=m["data"]["id"])).as_markup()
            return text, buttons
        mark = "🔴" if m["kind"] in ("alerts", "insight") else "🔔"
        return f"{mark} {m['title']}" + (f"\n{m['body']}" if m["body"] else ""), None

    async def send_waiting(self) -> int:
        """One round of the outbox. Returns how many were sent."""
        await self.db.one("select app.telegram_fill_outbox()")
        await self.db.one("select app.telegram_pod_reminders()")
        sent = 0
        for m in await self.db.rows("select * from app.telegram_take()"):
            error = None
            try:
                out = await self.outgoing(m)
                if out:
                    await self.bot.send_message(m["chat_id"], out[0], reply_markup=out[1])
                    sent += 1
            except TelegramForbiddenError:     # the person blocked the bot or deleted the chat
                await self.db.rows("select app.telegram_unlink(%s)", m["chat_id"])
                error = "blocked by the person"
            except TelegramRetryAfter as e:
                await asyncio.sleep(min(e.retry_after, 60))
                error = "Telegram asked to slow down"
            except Exception as e:  # noqa: BLE001 — one bad message doesn't stop the others
                error = said(e)
            await self.db.rows("select app.telegram_sent(%s, %s)", m["id"], error)
        return sent


def _hours(h):
    from datetime import timedelta
    return timedelta(hours=float(h))


async def private_only(handler, event, data):
    """Group firewall: only a person writing in their own private chat gets through."""
    msg = event.message if isinstance(event, CallbackQuery) else event
    chat, user = getattr(msg, "chat", None), event.from_user
    if chat is None or chat.type != ChatType.PRIVATE or user is None or user.is_bot or user.id != chat.id:
        return None
    return await handler(event, data)


GROUPS = (ChatType.GROUP, ChatType.SUPERGROUP)


def group_message(m: Message) -> tuple[dict, object | None]:
    """A group message as our columns, and the file to fetch, if any."""
    media, what, name, mime = None, None, None, None
    if m.photo:
        media, what, mime = "photo", m.photo[-1], "image/jpeg"
    elif m.document:
        media, what, name, mime = "file", m.document, m.document.file_name, m.document.mime_type
    elif m.voice or m.audio:
        media, what = "voice", m.voice or m.audio
        mime = what.mime_type
    elif m.video or m.video_note or m.animation:
        media = "video"
    elif m.sticker:
        media = "sticker"
    elif m.location or m.venue:
        media = "location"
    elif m.contact:
        media = "contact"
    at = m.location or (m.venue.location if m.venue else None)
    who = None if m.sender_chat else m.from_user                 # written in the name of the group or a channel: no person
    return {"id": m.message_id, "at": m.date.isoformat(), "from_id": who.id if who else None, "from": who.full_name if who else None, "username": who.username if who else None,
            "reply_to": m.reply_to_message.message_id if m.reply_to_message else None, "text": (m.text or m.caption or "").replace("\0", "").strip(), "media": media,
            "file_name": name, "mime": mime, "lat": at.latitude if at else None, "lon": at.longitude if at else None}, what


def group_listener(db: Db) -> Router:
    """Connected groups: save what is written, say nothing."""
    g = Router()
    g.message.filter(F.chat.type.in_(GROUPS))
    g.edited_message.filter(F.chat.type.in_(GROUPS))

    @g.message(F.migrate_to_chat_id)
    async def moved(m: Message):
        await db.rows("select app.telegram_group_moved(%s,%s)", m.chat.id, m.migrate_to_chat_id)

    @g.message()
    @g.edited_message()
    async def heard(m: Message):
        from .mail import save_file
        row, what = group_message(m)
        if (m.from_user and m.from_user.is_bot and not m.sender_chat) or not (row["text"] or row["media"]):
            return
        org = await db.one("select app.telegram_group_org(%s)", m.chat.id)
        if not org:
            return
        if what is not None and (what.file_size or 0) <= MAX_FILE and not m.edit_date:
            try:
                out = io.BytesIO()
                await m.bot.download(what, destination=out)
                ext = os.path.splitext(row["file_name"] or "")[1].lower() or {"photo": ".jpg", "voice": ".ogg"}.get(row["media"], "")
                row["sha"], path = await asyncio.to_thread(save_file, org, out.getvalue(), ext if re.fullmatch(r"\.[a-z0-9]{1,5}", ext) else "")
                row["path"] = str(path)
            except Exception as e:  # noqa: BLE001 — the message itself is still worth keeping
                log(f"group file not saved: {said(e)}")
        await db.rows("select app.telegram_group_message(%s,%s::jsonb)", m.chat.id, json.dumps(row))
    return g


def make_dispatcher(app: App) -> Dispatcher:
    r = Router()
    r.message.outer_middleware(private_only)
    r.callback_query.outer_middleware(private_only)
    db = app.db

    @r.my_chat_member()
    async def added_somewhere(e: ChatMemberUpdated, bot: Bot):
        if e.chat.type == ChatType.PRIVATE:
            return
        inside = ("member", "administrator", "restricted")
        if e.new_chat_member.status not in inside:
            await db.rows("select app.telegram_group_left(%s)", e.chat.id)
            return
        if await db.one("select app.telegram_group_org(%s)", e.chat.id):           # already connected, e.g. made an admin
            return
        if e.chat.type in GROUPS and await db.one("select app.telegram_group_added(%s,%s,%s)", e.chat.id, e.chat.title, e.from_user.id):
            log("connected to a group")
            await bot.send_message(e.chat.id, f"{t('group_hello', 'tg')}\n\n{t('group_hello', 'en')}")
            return
        log("added to a group nobody connected: leaving")
        try:
            await bot.send_message(e.chat.id, f"{t('group_unknown', 'tg')}\n\n{t('group_unknown', 'en')}")
        finally:
            await bot.leave_chat(e.chat.id)

    async def pair(m: Message, code: str) -> None:
        res = (await db.rows("select * from app.redeem_telegram_code(%s,%s,%s,%s)", code, m.chat.id, m.from_user.username, m.from_user.first_name))[0]
        if not res["ok"]:
            key = "blocked" if res["message"] == "blocked" else "bad_code"
            await m.answer(f"{t(key, 'tg')}\n{t(key, 'en')}")
            return
        me = await db.me(m.chat.id)
        if not me:
            await m.answer(f"{t('bad_code', 'tg')}\n{t('bad_code', 'en')}")
            return
        help_key = "help" if me["driver"] else "office_help"
        await m.answer(f"{t('linked', 'tg', name=me['name'])}\n{t('linked', 'en', name=me['name'])}\n\n{t(help_key, 'tg')}\n\n{t(help_key, 'en')}", reply_markup=languages())

    def languages() -> InlineKeyboardMarkup:
        b = InlineKeyboardBuilder()
        b.button(text="Тоҷикӣ", callback_data=LangCb(lang="tg"))
        b.button(text="English", callback_data=LangCb(lang="en"))
        return b.as_markup()

    async def linked(m: Message) -> dict | None:
        me = await db.me(m.chat.id)
        if not me:
            await m.answer(f"{t('hello_unlinked', 'tg')}\n{t('hello_unlinked', 'en')}")
        return me

    @r.message(CommandStart(deep_link=True, magic=F.args.regexp(r"^\d{6}$")))
    async def start_code(m: Message, command):
        await pair(m, command.args)

    @r.message(CommandStart())
    @r.message(Command("help"))
    async def start(m: Message):
        me = await linked(m)
        if me:
            await m.answer(t("help" if me["driver"] else "office_help", me["language"]))

    @r.message(Command("language"))
    async def language(m: Message):
        if await linked(m):
            await m.answer(f"{t('language', 'tg')} · {t('language', 'en')}", reply_markup=languages())

    @r.message(Command("stop"))
    async def stop(m: Message):
        await db.rows("select app.telegram_unlink(%s)", m.chat.id)
        await m.answer(f"{t('unlinked', 'tg')}\n{t('unlinked', 'en')}")

    @r.message(Command("load"))
    async def load(m: Message):
        me = await linked(m)
        if me:
            live = [x for x in me["loads"] if x["open"]]
            for x in live:
                text, buttons = load_card(x, me["language"])
                await m.answer(text, reply_markup=buttons)
            if not live:
                await m.answer(t("no_load", me["language"]))

    async def download(m: Message, what) -> bytes:
        out = io.BytesIO()
        await m.bot.download(what, destination=out)
        return out.getvalue()

    @r.message(F.photo)
    async def photo(m: Message):
        if await linked(m):
            data = await download(m, m.photo[-1])
            app.collector.add(m.chat.id, m.media_group_id, m.message_id, data, app.album_wait if m.media_group_id else app.single_wait)

    @r.message(F.document)
    async def document(m: Message):
        me = await linked(m)
        if not me:
            return
        d = m.document
        if (d.file_size or 0) > MAX_FILE or d.mime_type not in ("application/pdf", "image/jpeg", "image/png", "image/webp"):
            await m.answer(t("bad_file", me["language"]))
            return
        data = await download(m, d)
        if d.mime_type != "application/pdf":       # a photo sent "as a file"
            app.collector.add(m.chat.id, m.media_group_id, m.message_id, data, app.album_wait if m.media_group_id else app.single_wait)
        elif not data.startswith(b"%PDF"):
            await m.answer(t("bad_file", me["language"]))
        else:
            await app.save(me, m.chat.id, data, "application/pdf", re.sub(r"[^\w. -]", "_", d.file_name or "paper.pdf")[-100:], await asyncio.to_thread(_pages, data))

    @r.message(F.text)
    async def text(m: Message):
        if re.fullmatch(r"\s*\d{3}\s?\d{3}\s*", m.text) and not await db.me(m.chat.id):
            await pair(m, re.sub(r"\D", "", m.text))
            return
        me = await linked(m)
        if not me:
            return
        x = current_load(me) if me["driver"] else None
        if not x:
            await m.answer(t("no_load" if me["driver"] else "office_help", me["language"]))
            return
        await db.rows("select app.telegram_message(%s,%s,%s)", m.chat.id, x["id"], m.text)
        await m.answer(t("sent_dispatch", me["language"], ref=x["ref"]))

    @r.message()
    async def other(m: Message):
        me = await linked(m)
        if me:
            await m.answer(t("bad_file", me["language"]))

    # buttons ------------------------------------------------------------
    @r.callback_query(LangCb.filter())
    async def set_language(q: CallbackQuery, callback_data: LangCb):
        await db.rows("select app.telegram_set_language(%s,%s)", q.message.chat.id, callback_data.lang)
        await q.answer(t("language_set", callback_data.lang))

    @r.callback_query(KeepCb.filter())
    async def keep(q: CallbackQuery, callback_data: KeepCb):
        me = await db.me(q.message.chat.id)
        chat, photos, _ = app.kept.pop(callback_data.batch, (None, None, None))
        if not me or chat != q.message.chat.id:
            await q.answer(t("expired", me["language"] if me else "tg"), show_alert=True)
            return
        await q.answer()
        await q.message.edit_reply_markup(reply_markup=None)
        await app.save_photos(me, chat, photos)

    @r.callback_query(DocCb.filter())
    async def doc_kind(q: CallbackQuery, callback_data: DocCb):
        me = await db.me(q.message.chat.id)
        if not me or callback_data.kind not in DOCS:
            await q.answer()
            return
        await db.rows("select app.telegram_doc(%s,%s,%s,null)", q.message.chat.id, callback_data.doc, callback_data.kind)
        await q.answer("👍")
        if callback_data.ask and len(me["loads"]) > 1:
            await q.message.edit_text(f"{DOCS[callback_data.kind]}\n{t('which_load', me['language'])}", reply_markup=load_buttons(callback_data.doc, me["loads"]))
        else:
            await q.message.edit_text(t("thanks", me["language"], what=DOCS[callback_data.kind]))

    @r.callback_query(LoadCb.filter())
    async def doc_load(q: CallbackQuery, callback_data: LoadCb):
        me = await db.me(q.message.chat.id)
        if not me:
            await q.answer()
            return
        await db.rows("select app.telegram_doc(%s,%s,null,%s)", q.message.chat.id, callback_data.doc, callback_data.load)
        await q.answer("👍")
        ref = next((x["ref"] for x in me["loads"] if x["id"] == callback_data.load), "")
        await q.message.edit_text(t("thanks", me["language"], what=ref))

    @r.callback_query(ReadCb.filter())
    async def confirm_read(q: CallbackQuery, callback_data: ReadCb):
        me = await db.me(q.message.chat.id)
        ok = bool(me) and await db.one("select app.telegram_confirm_announcement(%s,%s)", q.message.chat.id, callback_data.ann)
        await q.answer(t("confirmed" if ok else "withdrawn", me["language"] if me else "tg"), show_alert=not ok)
        await q.message.edit_reply_markup(reply_markup=None)

    @r.callback_query(StopCb.filter())
    async def tap_stop(q: CallbackQuery, callback_data: StopCb):
        chat = q.message.chat.id
        res = await db.one("select app.telegram_stop(%s,%s,%s)", chat, callback_data.stop, callback_data.which)
        me = await db.me(chat)
        if not me:
            await q.answer()
            return
        await q.answer(t("already" if res == "already" else f"{callback_data.which}_ok", me["language"]))
        x = next((x for x in me["loads"] if any(s["id"] == callback_data.stop for s in x["stops"])), None)
        if x and res != "already":
            text, buttons = load_card(x, me["language"])
            await q.message.edit_text(text, reply_markup=buttons)

    @r.error()
    async def failed(e):
        log(f"update failed: {said(e.exception)}")
        u = e.update
        try:
            if u.callback_query:
                await u.callback_query.answer(f"{t('error', 'tg')} {t('error', 'en')}", show_alert=True)
            elif u.message and u.message.chat.type == ChatType.PRIVATE:
                await u.message.answer(f"{t('error', 'tg')}\n{t('error', 'en')}")
        except Exception:  # noqa: BLE001 — Telegram itself is unreachable
            pass
        return True

    dp = Dispatcher()
    dp.include_router(group_listener(db))      # first: the router above turns away everything that isn't a private chat
    dp.include_router(r)
    return dp


def _pages(pdf: bytes) -> int:
    try:
        from pypdf import PdfReader
        return len(PdfReader(io.BytesIO(pdf)).pages)
    except Exception:  # noqa: BLE001
        return 1


async def serve(token: str, heartbeat=None) -> None:
    """Run until something breaks; the caller starts it again."""
    bot = Bot(token)
    app = App(Db(), bot)
    dp = make_dispatcher(app)

    async def sender():
        beat = 0.0
        while True:
            status = "ok"
            try:
                await app.send_waiting()
            except Exception as e:  # noqa: BLE001
                status = "error"
                log(f"sending failed: {said(e)}")
            if heartbeat and time.monotonic() >= beat:
                await asyncio.to_thread(heartbeat, "telegram", status)
                beat = time.monotonic() + 60
            await asyncio.sleep(15)

    await bot.delete_webhook()
    who = await bot.get_me()
    log(f"listening as @{who.username}")
    task = asyncio.create_task(sender())
    try:
        await dp.start_polling(bot, handle_signals=False, allowed_updates=["message", "edited_message", "callback_query", "my_chat_member"], tasks_concurrency_limit=20)
    finally:
        task.cancel()


def run_forever(heartbeat=None) -> None:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        raise SystemExit("TELEGRAM_BOT_TOKEN is not set (make a bot with @BotFather in Telegram)")
    wait = 5
    while True:
        began = time.monotonic()
        try:
            asyncio.run(serve(token, heartbeat))
        except TelegramUnauthorizedError:
            log("Telegram doesn't accept this token: check TELEGRAM_BOT_TOKEN")
            wait = 600
        except Exception as e:  # noqa: BLE001 — the token must never reach the log
            log(f"stopped: {said(e).replace(token, '…')}")
        if heartbeat:
            heartbeat("telegram", "error")
        wait = 5 if time.monotonic() - began > 120 else min(wait * 2, 600)
        time.sleep(wait)


if __name__ == "__main__":
    print(json.dumps({"error": "run it with: python -m ingest telegram"}))
