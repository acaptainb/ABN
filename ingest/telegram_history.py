"""The old group chat, from Telegram Desktop → "Export chat history" → JSON. A bot can't read messages from before it joined.

  python -m ingest telegram-import <folder | result.json | export.zip> [--mode preview|commit]

Loading the same export again, or a newer one, adds only what is missing. After it (and for every new message in a connected group)
`link()` works out the driver, truck and load with plain code:
  load    its number in the text, else the driver's only load that day
  truck   named in the text ("truck 104", "трак 104"), else the load's, else the one the driver was assigned to that day
"""
from __future__ import annotations

import hashlib
import json
import mimetypes
import re
import unicodedata
import zipfile
from bisect import bisect_right
from datetime import date, datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path

from .mail import save_file

MAX_FILE = 25 * 1024 * 1024                 # bigger files (videos) are only mentioned
MAX_UNZIPPED = 8 * 1024 ** 3
MEDIA = {"sticker": "sticker", "animation": "video", "video_file": "video", "video_message": "video", "voice_message": "voice", "audio_file": "voice"}


class NotAnExport(Exception):
    """The message is for the person who chose the file."""


# ───────────── reading the export ─────────────
def open_export(path: Path, work: Path) -> Path:
    """Folder, result.json or zip → the folder that holds result.json."""
    if path.is_file() and zipfile.is_zipfile(path):
        work.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(path) as z:
            if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
                raise NotAnExport("This zip is larger than 8 GB when opened. Export without videos.")
            z.extractall(work)              # zipfile drops "..", drive letters and leading slashes itself
        path = work
    if path.is_file():
        if path.suffix.lower() == ".json":
            return path.parent if path.name == "result.json" else path
        raise NotAnExport("Choose the folder or zip of a Telegram Desktop export.")
    found = sorted(path.rglob("result.json"), key=lambda p: len(p.parts))
    if not found:
        if next(path.rglob("messages.html"), None):
            raise NotAnExport("This export is HTML. In Telegram Desktop choose the format “Machine-readable JSON” and export again.")
        raise NotAnExport("There is no result.json in it. Export the chat from Telegram Desktop with the format JSON.")
    return found[0].parent


def chats_in(folder: Path) -> list[dict]:
    file = folder if folder.is_file() else folder / "result.json"
    try:
        data = json.loads(file.read_text("utf-8"))
    except ValueError as e:
        raise NotAnExport("result.json is damaged or not finished. Export again.") from e
    chats = data["chats"]["list"] if isinstance(data.get("chats"), dict) and "list" in data["chats"] else [data]
    # only groups: private chats, bots and saved messages in a full export are nobody's business here
    groups = [c for c in chats if "messages" in c and c.get("type") in ("private_group", "private_supergroup", "public_supergroup")]
    if not groups:
        raise NotAnExport("There is no group chat in this export. Open the group in Telegram Desktop and use its own Export chat history.")
    return groups


def bot_id(chat: dict) -> int:
    """The export numbers chats 1234; the bot sees -1234 (group) or -1001234 (supergroup)."""
    return -int(chat["id"]) if chat["type"] == "private_group" else int(f"-100{chat['id']}")


def plain(text) -> str:
    """Text is a string, or a list of strings and {"type","text"} pieces (bold, links, phone numbers)."""
    if isinstance(text, list):
        return "".join(t if isinstance(t, str) else str(t.get("text", "")) for t in text)
    return str(text or "")


def parse(m: dict) -> dict | None:
    """One exported message → our columns, or None for "X joined the group" and the like."""
    if m.get("type") != "message" or m.get("id") is None:
        return None
    who = str(m.get("from_id") or "")
    media = MEDIA.get(m.get("media_type")) or ("photo" if m.get("photo") else "file" if m.get("file") else "location" if m.get("location_information") else
                                               "contact" if m.get("contact_information") else None)
    name = m.get("photo") or m.get("file")
    loc = m.get("location_information") or {}
    text = unicodedata.normalize("NFC", plain(m.get("text"))).replace("\0", "").strip()
    if not text and not media:
        return None
    at = int(m["date_unixtime"]) if m.get("date_unixtime") else None
    return {"message_id": int(m["id"]),
            # exports older than 2022 have only local time without a zone: the computer that made the export
            "sent_at": datetime.fromtimestamp(at, timezone.utc) if at else datetime.fromisoformat(m["date"]).astimezone(),
            "from_id": int(who[4:]) if re.fullmatch(r"user\d+", who) else None, "from": m.get("from") or "Deleted account",
            "reply_to": m.get("reply_to_message_id"), "text": text or None, "media": media,
            "path": name if isinstance(name, str) and not name.startswith("(") else None,         # "(File not included. …)"
            "file_name": m.get("file_name"), "mime": m.get("mime_type") or ("image/jpeg" if media == "photo" else None),
            "lat": loc.get("latitude"), "lon": loc.get("longitude")}


# ───────────── who is who ─────────────
CYR = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюяғӣқӯҳҷў", ("a", "b", "v", "g", "d", "e", "yo", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh",
               "sh", "", "y", "", "e", "yu", "ya", "gh", "i", "q", "u", "h", "j", "u"), strict=True))


def latin(name: str) -> list[str]:
    """Name → lowercase Latin words, with the spellings that differ from person to person made equal."""
    s = "".join(CYR.get(ch, ch) for ch in name.lower())
    s = "".join(ch for ch in unicodedata.normalize("NFD", s) if not unicodedata.combining(ch))
    for a, b in (("kh", "h"), ("gh", "g"), ("zh", "j"), ("dj", "j"), ("yo", "o"), ("iy", "i"), ("ii", "i"), ("y", "i"), ("q", "k"), ("w", "v"), ("ph", "f"), ("ck", "k"), ("x", "h")):
        s = s.replace(a, b)
    s = re.sub(r"c(?!h)", "k", s)
    return [w for w in re.findall(r"[a-z]+", s) if len(w) > 1]


def romanize(name: str) -> str:
    """Маркус → Markus, for showing a name to the AI: a Cyrillic name makes it answer in that language."""
    out = "".join(CYR[ch.lower()].capitalize() if ch.lower() in CYR and ch != ch.lower() else CYR.get(ch, ch) for ch in unicodedata.normalize("NFC", name))
    return out or name


def name_score(a: str, b: str) -> float:
    """0–1: how well the shorter name's words are found in the longer one."""
    x, y = sorted((latin(a), latin(b)), key=len)
    if not x:
        return 0.0
    got = [max(SequenceMatcher(None, w, v).ratio() for v in y) for w in x]
    score = sum(got) / len(got)
    return score if len(x) > 1 else score * 0.85             # a first name alone is never a sure match


def guess_person(name: str, people: list[dict]) -> int | None:
    """The one driver this name fits, or None when nobody or more than one does."""
    ranked = sorted(((max(name_score(name, n) for n in [p["full_name"], *(p["aliases"] or [])]), p["id"]) for p in people), reverse=True)
    if not ranked or ranked[0][0] < 0.8 or (len(ranked) > 1 and ranked[0][0] - ranked[1][0] < 0.08):
        return None
    return ranked[0][1]


def _senders(conn, names: dict[int, str]) -> dict[int, int]:
    """telegram user id → our row. New ones get the person from a linked Telegram, else a guess that someone must confirm."""
    people = conn.execute("select id, full_name, aliases from people").fetchall()
    links = {r["chat_id"]: r for r in conn.execute("select chat_id, person_id, user_id from telegram_links where active").fetchall()}
    have = {r["telegram_id"]: r["id"] for r in conn.execute("select id, telegram_id from telegram_senders").fetchall()}
    for tg, name in names.items():
        if tg in have:
            continue
        ln = links.get(tg)
        have[tg] = conn.execute("""insert into telegram_senders (telegram_id, name, person_id, user_id, confirmed) values (%s,%s,%s,%s,%s)
                                   on conflict (org_id, telegram_id) do update set name = telegram_senders.name returning id""",
                                (tg, name[:200], ln["person_id"] if ln else guess_person(name, people), ln["user_id"] if ln else None, bool(ln))).fetchone()["id"]
    return have


# ───────────── import ─────────────
def run(conn, path: Path, mode: str = "preview", work: Path | None = None) -> dict:
    folder = open_export(path, work or path.with_suffix(".open"))
    base = (folder if folder.is_dir() else folder.parent).resolve()
    out = []
    org = conn.execute("select app.org_id() id").fetchone()["id"]
    for chat in chats_in(folder):
        rows = [p for p in map(parse, chat["messages"]) if p]
        if not rows:
            continue
        have = {r["message_id"] for r in conn.execute("select m.message_id from telegram_messages m join telegram_chats c on c.id = m.chat where c.chat_id = %s", (bot_id(chat),)).fetchall()}
        new = [r for r in rows if r["message_id"] not in have]
        names = {r["from_id"]: r["from"] for r in rows if r["from_id"]}
        files = [r for r in new if r["path"]]
        info = {"title": chat.get("name") or "Group", "messages": len(rows), "new": len(new), "people": len(names), "from": min(r["sent_at"] for r in rows).date(), "to": max(r["sent_at"] for r in rows).date(),
                "photos": sum(r["media"] == "photo" for r in new), "files": len(files), "files_left_out": sum(1 for r in new if r["media"] in ("photo", "file") and not r["path"])}
        out.append(info)
        if mode != "commit" or not new:
            continue
        senders = _senders(conn, names)
        cid = conn.execute("""insert into telegram_chats (chat_id, title) values (%s, %s) on conflict (org_id, chat_id) do update set title = telegram_chats.title returning id""",
                           (bot_id(chat), info["title"][:200])).fetchone()["id"]
        missing = 0
        for i, r in enumerate(new, 1):
            sha = stored = None
            if r["path"] and r["media"] != "sticker":
                f = (base / r["path"]).resolve()
                if not f.is_relative_to(base) or not f.is_file() or f.stat().st_size > MAX_FILE:   # a path in the file must not lead out of the export
                    missing += 1
                else:
                    sha, stored = save_file(org, f.read_bytes(), f.suffix.lower() if re.fullmatch(r"\.[a-z0-9]{1,5}", f.suffix.lower()) else "")
                    r["mime"] = r["mime"] or mimetypes.guess_type(f.name)[0]
            conn.execute("""insert into telegram_messages (chat, message_id, sent_at, sender, reply_to, text, media, file_name, mime, stored_path, sha256, lat, lon, source)
                            values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'export') on conflict (chat, message_id) do nothing""",
                         (cid, r["message_id"], r["sent_at"], senders.get(r["from_id"]), r["reply_to"], r["text"], r["media"], r["file_name"], r["mime"], str(stored) if stored else None, sha, r["lat"], r["lon"]))
            if i % 500 == 0:                # a long import that is interrupted goes on from here next time
                conn.commit()
        info["files_missing"] = missing
        info["linked"] = link(conn, cid)
        conn.commit()
    if not out:
        raise NotAnExport("The export has no messages in it.")
    return {"mode": mode, "chats": out}


# ───────────── driver, truck, load ─────────────
UNIT = r"(?:truck|trk|unit|trak|трак|юнит|мошин\w*|машин\w*|№|#)\s*[:#№]?\s*([A-Za-z0-9][A-Za-z0-9-]{0,11})(?![\w-])"      # then looked up among the real unit numbers


class Fleet:
    """Everything needed to say which load or truck a message is about, loaded once."""

    def __init__(self, conn):
        self.units = {r["unit_no"].lower().lstrip("0"): r["id"] for r in conn.execute("select id, unit_no from trucks order by active, id").fetchall()}
        self.refs: dict[str, set[tuple]] = {}
        self.person_loads: dict[int, list[tuple]] = {}
        self.assigned: dict[int, list[tuple]] = {}
        on_truck: dict[int, list[tuple]] = {}
        for a in conn.execute("select truck_id, person_id, start_date, coalesce(end_date, '9999-12-31') end_date from truck_assignments order by start_date").fetchall():
            self.assigned.setdefault(a["person_id"], []).append((a["start_date"], a["end_date"], a["truck_id"]))
            on_truck.setdefault(a["truck_id"], []).append((a["start_date"], a["end_date"], a["person_id"]))
        for ld in conn.execute("""select id, truck_id, person_id, load_number, trip_id, pu_date, greatest(coalesce(del_date, pu_date), pu_date) del_date
                                    from loads where void_key = 0 and dispatch_status <> 'cancelled' and pu_date is not null order by pu_date""").fetchall():
            for ref in (ld["load_number"], ld["trip_id"]):
                key = re.sub(r"[^a-z0-9]", "", (ref or "").lower())
                if len(key) >= 5 and re.search(r"\d{3}", key):           # "101" in a message is not a load number
                    self.refs.setdefault(key, set()).add((ld["id"], ld["truck_id"]))
            crew = [ld["person_id"]] if ld["person_id"] else [p for a, b, p in on_truck.get(ld["truck_id"], []) if a <= ld["pu_date"] <= b]
            for p in crew:
                self.person_loads.setdefault(p, []).append((ld["pu_date"], ld["del_date"], ld["id"], ld["truck_id"]))

    def truck_of(self, person: int | None, day: date) -> int | None:
        spans = self.assigned.get(person, [])
        for start, end, truck in reversed(spans[:bisect_right(spans, day, key=lambda s: s[0])]):
            if end >= day:
                return truck
        return None

    def match(self, text: str, person: int | None, day: date) -> tuple[int | None, int | None, str | None]:
        """(truck, load, why)"""
        named = {self.units[u] for u in (m.lower().lstrip("0") for m in re.findall(UNIT, text, re.I)) if u in self.units}
        truck = named.pop() if len(named) == 1 else None
        hits = {x for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9#-]{4,}", text) for x in self.refs.get(re.sub(r"[^a-z0-9]", "", w.lower()), ())}
        if len(hits) == 1:
            load, on = next(iter(hits))
            return truck or on, load, "load number in the message"
        if truck:
            return truck, None, "truck named in the message"
        mine = [x for x in self.person_loads.get(person, []) if x[0] <= day <= x[1] + timedelta(days=1)]
        if len(mine) == 1:
            return mine[0][3], mine[0][2], "the driver's load that day"
        truck = self.truck_of(person, day)
        return truck, None, "the driver's truck that day" if truck else None


def link(conn, chat: int | None = None, since: datetime | None = None, only_new: bool = False) -> int:
    """Set truck and load on messages. Only a confirmed sender counts: a wrong guess
    would show one driver's papers to another. Run again after a sender is matched to a driver or loads were entered."""
    fleet, n, last = Fleet(conn), 0, 0
    tz = conn.execute("select app.org_tz() tz").fetchone()["tz"]
    while True:
        rows = conn.execute("""select m.id, concat_ws(' ', m.text, m.file_name) as text, (m.sent_at at time zone %s)::date as day, case when s.confirmed then s.person_id end person_id, m.truck_id, m.load_id, m.link_reason
                                 from telegram_messages m left join telegram_senders s on s.id = m.sender
                                where m.id > %s and (%s::bigint is null or m.chat = %s) and (%s::timestamptz is null or m.sent_at >= %s) and (not %s or m.link_reason is null)
                                order by m.id limit 5000""", (tz, last, chat, chat, since, since, only_new)).fetchall()
        if not rows:
            return n
        last = rows[-1]["id"]
        for r in rows:
            truck, load, why = fleet.match(r["text"], r["person_id"], r["day"])
            if (truck, load, why) != (r["truck_id"], r["load_id"], r["link_reason"]):
                conn.execute("update telegram_messages set truck_id = %s, load_id = %s, link_reason = %s where id = %s", (truck, load, why, r["id"]))
                if load:       # a paper saved before the load was known
                    conn.execute("update documents d set load_id = %s, category = 'load' from telegram_messages m where m.id = %s and d.id = m.document_id and d.load_id is null", (load, r["id"]))
            n += why is not None
