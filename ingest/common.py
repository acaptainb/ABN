"""Shared parsing helpers. Money is always integer cents; never floats."""
from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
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
    if v is None or str(v).strip() in ("", "-"):
        return None
    try:
        return Decimal(re.sub(r"[^\d.\-]", "", str(v)))
    except InvalidOperation:
        raise RowError(f"not a number: {v!r}")


_DATE_FORMATS = ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y", "%m-%d-%Y", "%d-%b-%Y", "%b %d, %Y", "%Y/%m/%d", "%m/%d/%Y %H:%M", "%m/%d/%Y %I:%M %p",
                 "%m/%d/%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%m/%d/%y %H:%M", "%Y-%m-%d %H:%M")


def parse_dt(v, t=None, tz: ZoneInfo = CENTRAL) -> datetime | None:
    """Parse a date (and optional separate time) as local time in `tz` (US Central by default), return aware datetime."""
    if v is None or str(v).strip() == "":
        return None
    if isinstance(v, datetime):
        dt = v
    elif isinstance(v, date):
        dt = datetime(v.year, v.month, v.day)
    else:
        s = str(v).strip()
        if t not in (None, ""):
            s = f"{s} {str(t).strip()}"
        s = re.sub(r"\s+", " ", s).replace("Z", "")
        dt = None
        for fmt in _DATE_FORMATS + tuple(f"{f} %H:%M:%S" for f in ("%m/%d/%Y",)) + ("%m/%d/%Y %I:%M:%S %p",):
            try:
                dt = datetime.strptime(s, fmt)
                break
            except ValueError:
                continue
        if dt is None:
            try:
                dt = datetime.fromisoformat(s)
            except ValueError:
                raise RowError(f"not a date: {v!r}")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt


def parse_date(v) -> date | None:
    dt = parse_dt(v)
    return dt.astimezone(CENTRAL).date() if dt else None


def norm(h: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(h or "").lower())


def last4(v) -> str:
    s = re.sub(r"[^0-9A-Za-z]", "", str(v or ""))
    if len(s) < 4:
        raise RowError(f"card number too short: {v!r}")
    return s[-4:]


def read_table(path: Path) -> list[list]:
    """Rows of cells from CSV/TXT or the first sheet of an XLSX."""
    suffix = path.suffix.lower()
    if suffix in (".xlsx", ".xlsm", ".xls"):
        from openpyxl import load_workbook
        wb = load_workbook(path, read_only=True, data_only=True)
        ws = wb.worksheets[0]
        return [list(r) for r in ws.iter_rows(values_only=True)]
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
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
