"""Shared parsing helpers. Money is always integer cents; never floats."""
from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timezone
from decimal import Decimal, InvalidOperation
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

CENTRAL = ZoneInfo("America/Chicago")


class RowError(Exception):
    """A row that can't be imported. Reported to the user, never inserted."""


def cents(v) -> int | None:
    """'$1,234.56' → 123456 · '(12.00)' → -1200 · '' → None"""
    if v is None:
        return None
    if isinstance(v, (int,)):
        return v * 100
    if isinstance(v, float):
        v = repr(v)
    s = str(v).strip()
    if s in ("", "-", "—"):
        return None
    neg = s.startswith("(") and s.endswith(")") or s.startswith("-") or s.endswith("-")
    s = re.sub(r"[^\d.]", "", s)
    if not s:
        return None
    try:
        d = Decimal(s)
    except InvalidOperation:
        raise RowError(f"not a dollar amount: {v!r}")
    c = int((d * 100).quantize(Decimal("1")))
    return -c if neg else c


def number(v) -> Decimal | None:
    s = "" if v is None else str(v).strip()
    if not re.search(r"\d", s):                         # empty, "-", "N/A", "none"
        if s.strip("-–—. ") == "" or s.lower() in ("n/a", "na", "n.a.", "none", "null", "unknown", "nan"):
            return None
        raise RowError(f"not a number: {v!r}")
    neg = s.startswith("(") and s.endswith(")") or s.startswith("-") or s.endswith("-")
    try:
        d = Decimal(re.sub(r"[^\d.]", "", s))
    except InvalidOperation:
        raise RowError(f"not a number: {v!r}")
    return -d if neg else d


_DATES = ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y", "%m-%d-%Y", "%m-%d-%y", "%d-%b-%Y", "%d-%b-%y", "%b %d %Y", "%B %d %Y", "%d %b %Y", "%Y/%m/%d", "%Y%m%d", "%m.%d.%Y")
_TIMES = ("%H:%M:%S", "%H:%M", "%I:%M:%S %p", "%I:%M %p", "%I %p", "%H%M", "%H%M%S", "%H:%M:%S.%f")
_DATE_PART = re.compile(r"^(\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[ -][A-Za-z]{3}[ -]\d{2,4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4}|\d{8})(?:[T ,]+(.*))?$")


def _try(s: str, formats) -> datetime | None:
    for fmt in formats:
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


def parse_time(t) -> time | None:
    """"8:15 PM", "20:15:00 CST", 815, or an Excel time → a clock time. None when the cell is empty."""
    if t is None or str(t).strip() == "":
        return None
    if isinstance(t, datetime):
        return t.time()
    if isinstance(t, time):
        return t
    if isinstance(t, float) and 0 <= t < 1:               # Excel keeps a time as a part of a day
        sec = round(t * 86400) % 86400
        return time(sec // 3600, sec % 3600 // 60, sec % 60)
    s = re.sub(r"\s+", " ", str(t).strip().upper())
    s = re.sub(r"\s*\(?\b(?:[ECMPA][SD]?T|LOCAL)\)?$", "", s)                     # the place decides the zone, not the label
    s = re.sub(r"(?<=\d)\s*([AP])\.?M\.?$", r" \1M", s)
    if re.fullmatch(r"\d{1,4}", s):                      # 815 → 08:15
        s = s.zfill(4)
    got = _try(s, _TIMES)
    if got is None:
        raise RowError(f"not a time: {t!r}")
    return got.time()


def parse_dt(v, t=None, tz: ZoneInfo = CENTRAL) -> datetime | None:
    """Parse a date (and optional separate time) as local time in `tz` (US Central by default), return aware datetime.
    A stamp that names its own offset ("…Z", "…-05:00") keeps it."""
    if v is None or str(v).strip() == "":
        return None
    if isinstance(v, datetime):
        dt = v
    elif isinstance(v, date):
        dt = datetime(v.year, v.month, v.day)
    else:
        s = re.sub(r"\s+", " ", str(v).strip())
        if re.match(r"^\d{4}-\d\d-\d\d[T ]\d\d:\d\d.*(Z|[+-]\d\d:?\d\d)$", s):
            return datetime.fromisoformat(s)
        m = _DATE_PART.match(s)
        day = _try(m.group(1).replace(",", "").replace(".", "" if m.group(1)[0].isalpha() else "."), _DATES) if m else None
        if day is None:
            raise RowError(f"not a date: {v!r}")
        dt = datetime.combine(day.date(), parse_time(m.group(2)) or time())
    clock = parse_time(t)
    if clock is not None:
        dt = dt.replace(hour=clock.hour, minute=clock.minute, second=clock.second)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt


def parse_date(v) -> date | None:
    dt = parse_dt(v)
    return dt.astimezone(CENTRAL).date() if dt else None


def norm(h: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(h or "").lower())


def last4(v) -> str:
    if isinstance(v, int) and 0 <= v < 1000:              # Excel drops the zeros of card 0042
        v = f"{v:04d}"
    s = re.sub(r"[^0-9A-Za-z]", "", str(v or ""))
    if len(s) < 4:
        raise RowError(f"card number too short: {v!r}")
    return s[-4:]


class _Tables(HTMLParser):
    """The rows of every table in a web page saved as .xls (many portals' "Export to Excel")."""
    def __init__(self):
        super().__init__()
        self.rows: list[list[str]] = []
        self.cell: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.rows.append([])
        elif tag in ("td", "th"):
            self.cell = []
            self.span = next((int(v) for k, v in attrs if k == "colspan" and (v or "").isdigit()), 1)

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None:
            if not self.rows:
                self.rows.append([])
            self.rows[-1] += [" ".join("".join(self.cell).split())] + [""] * (min(self.span, 50) - 1)
            self.cell = None


def _plain(v):
    return int(v) if isinstance(v, float) and v.is_integer() else v      # unit 101 and card 1234, not 101.0 and 1234.0


def read_table(path: Path) -> list[list]:
    """Rows of cells from CSV/TXT, XLSX (the first sheet with a table), or a web page named .xls. Goes by the content, not the file name."""
    with path.open("rb") as fh:
        start = fh.read(8)
    if start.startswith(b"PK"):
        from openpyxl import load_workbook
        try:
            wb = load_workbook(path, read_only=True, data_only=True)
        except Exception as e:
            raise RowError("This file isn't an Excel sheet ABN can open. Save it as .xlsx or .csv and try again.") from e
        rows: list[list] = []
        try:
            for ws in wb.worksheets:
                ws.reset_dimensions()                         # some programs write a wrong size, which would hide rows
                rows = [[_plain(c) for c in r] for r in ws.iter_rows(values_only=True)]
                if sum(1 for r in rows if sum(c not in (None, "") for c in r) >= 2) >= 2:
                    return rows
            return rows
        finally:
            wb.close()
    if start.startswith(b"\xd0\xcf\x11\xe0"):
        raise RowError("This is the old Excel format (.xls), or a password-protected file. Open it in Excel, choose Save As .xlsx without a password, and import that.")
    if start.startswith(b"%PDF"):
        raise RowError("This is a PDF. Download the CSV or Excel version of the report instead.")
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if re.search(r"<(html|table|!doctype html)", text[:2000], re.I):
        page = _Tables()
        page.feed(text)
        return [r for r in page.rows if r]
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",\t;|")
    except csv.Error:
        dialect = csv.excel
    return [r for r in csv.reader(io.StringIO(text), dialect)]


@dataclass
class Mapping:
    columns: dict[str, int | None]
    headers: list[str]
    header_row: int
    missing: list[str] = field(default_factory=list)

    def get(self, row: list, key: str):
        i = self.columns.get(key)
        if i is None or i >= len(row):
            return None
        v = row[i]
        return v.strip() if isinstance(v, str) else v

    def described(self) -> dict[str, str | None]:
        return {k: (self.headers[i] if i is not None else None) for k, i in self.columns.items()}


def map_columns(rows: list[list], aliases: dict[str, list[str]], required: list[str], scan: int = 25) -> Mapping:
    """Find the header row (exports often have a title block first) and map canonical names to columns."""
    best = (-1, 0)
    for r_i, row in enumerate(rows[:scan]):
        cells = [norm(c) for c in row]
        hits = sum(1 for al in aliases.values() if any(norm(a) in cells for a in al))
        if hits > best[1]:
            best = (r_i, hits)
    r_i = max(best[0], 0)
    headers = [str(c or "").strip() for c in (rows[r_i] if rows else [])]
    cells = [norm(c) for c in headers]
    cols: dict[str, int | None] = {}
    for key, al in aliases.items():
        idx = None
        for a in al:  # alias order = preference
            if norm(a) in cells:
                idx = cells.index(norm(a))
                break
        cols[key] = idx
    missing = [k for k in required if cols.get(k) is None]
    return Mapping(cols, headers, r_i, missing)


def data_rows(rows: list[list], m: Mapping):
    """(1-based file row number, row) for non-empty rows after the header."""
    for i, row in enumerate(rows[m.header_row + 1:], start=m.header_row + 2):
        if not row or all(c is None or str(c).strip() == "" for c in row):
            continue
        first = str(row[0] or "").strip().lower()
        if first.startswith(("total", "grand total", "subtotal")):
            continue
        yield i, row


def jsonable(d: dict) -> dict:
    out = {}
    for k, v in d.items():
        if isinstance(v, (datetime, date)):
            out[k] = v.isoformat()
        elif isinstance(v, Decimal):
            out[k] = float(v)
        else:
            out[k] = v
    return out


def utcnow():
    return datetime.now(timezone.utc)
