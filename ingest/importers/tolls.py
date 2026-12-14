"""Toll statements (PrePass, Bestpass, E-ZPass, I-PASS…): one row per plaza crossing.

Matched to trucks by the transponder on the truck (Admin → Trucks), else the unit number or plate on the statement.
The money itself reaches the P&L through the bank payment to the toll company; these rows explain it.
"""
from __future__ import annotations

import re
from collections import Counter

from ..common import RowError, cents, parse_date, parse_dt
from ..timezones import CENTRAL, tz_for
from .base import Importer
from .util import raw, truck_by_unit

TOLL_COLS = {
    "transponder": ["Transponder", "Transponder Number", "Transponder #", "Transponder ID", "Tag Number", "Tag #", "Tag ID", "Tag", "Device Number", "Device #", "Tag/Plate Number"],
    "plate": ["License Plate", "Plate", "Plate Number", "LP", "LP Number"],
    "unit": ["Unit", "Unit Number", "Unit #", "Truck", "Truck Number", "Vehicle", "Vehicle ID", "Equipment", "Equipment ID"],
    "date": ["Exit Date", "Transaction Date", "Toll Date", "Trans Date", "Travel Date", "Date/Time", "Transaction Date/Time", "Exit Date/Time", "Date"],
    "time": ["Exit Time", "Transaction Time", "Toll Time", "Trans Time", "Time"],
    "posted": ["Posting Date", "Posted Date", "Post Date", "Invoice Date"],
    "agency": ["Agency", "Toll Agency", "Authority", "Toll Authority", "Agency Name"],
    "plaza": ["Exit Plaza", "Plaza", "Exit Location", "Location", "Facility", "Plaza Name", "Exit"],
    "state": ["State", "ST", "Agency State"],
    "amount": ["Toll Amount", "Toll", "Amount", "Net Amount", "Charge", "Total", "Transaction Amount"],
    "kind": ["Transaction Type", "Type", "Description", "Activity"],
    "provider": ["Provider", "Toll Provider", "Account Type"],
}
# Money put into the account, not a toll
NOT_A_TOLL = re.compile(r"payment|replenish|pre-?paid|deposit|balance|statement|account fee", re.I)
TOLL_CREDIT = re.compile(r"credit|refund|rebate|revers|adjust", re.I)


def tag(v) -> str:
    """'011 0039-8812' and '1100398812' are the same transponder."""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return re.sub(r"[^A-Z0-9]", "", str(v or "").upper()).lstrip("0")


class TollImporter(Importer):
    source = "toll"
    table = "toll_tx"
    aliases = TOLL_COLS
    required = ["date", "amount"]

    def mapping(self, rows, ctx):
        m = super().mapping(rows, ctx)
        # Some agencies list tolls as negative (money leaving the account), others as positive. Go by what most rows do.
        minus = plus = 0
        if m.columns.get("amount") is not None:
            for row in rows[m.header_row + 1:]:
                try:
                    c = cents(m.get(row, "amount")) if row else None
                except RowError:
                    continue
                kind_str = str(m.get(row, "kind") or "")
                if c and not NOT_A_TOLL.search(kind_str) and not TOLL_CREDIT.search(kind_str):
                    minus, plus = minus + (c < 0), plus + (c > 0)
        ctx.cache["toll_sign"] = -1 if minus > plus else 1
        return m

    def parse(self, m, row, ctx):
        if NOT_A_TOLL.search(str(m.get(row, "kind") or "")):
            return []
        amt = cents(m.get(row, "amount"))
        if amt is None:
            raise RowError("missing amount")
        if amt == 0:
            return []
        state = str(m.get(row, "state") or "").strip().upper() or None
        ts = parse_dt(m.get(row, "date"), m.get(row, "time"))
        if ts is None:
            raise RowError("missing date")
        has_time = (ts.hour, ts.minute, ts.second) != (0, 0, 0) or m.get(row, "time") not in (None, "")
        if has_time and ts.tzinfo is CENTRAL:
            ts = ts.replace(tzinfo=tz_for(state))
        plate = re.sub(r"[^A-Z0-9]", "", str(m.get(row, "plate") or "").upper()) or None
        rec = dict(provider=str(m.get(row, "provider") or "").strip() or "Toll", transponder=tag(m.get(row, "transponder")), plate=plate,
                   ts=ts, has_time=has_time, posted_date=parse_date(m.get(row, "posted")), agency=m.get(row, "agency") or None,
                   plaza=str(m.get(row, "plaza") or "").strip(), state=state, amount_cents=amt * ctx.cache["toll_sign"],
                   truck_id=truck_by_unit(ctx, m.get(row, "unit")), raw=raw(m, row))
        # The same crossing twice in one file is kept (rule T1 reports it); importing the file's period again is not.
        seen: Counter = ctx.cache.setdefault("toll_seen", Counter())
        key = (rec["provider"], rec["transponder"], rec["ts"], rec["plaza"], rec["amount_cents"])
        seen[key] += 1
        return [{**rec, "seq": seen[key]}]

    def finish(self, ctx, batch_id, records):
        link_trucks(ctx.conn)
        n = ctx.conn.execute("select count(*) n from toll_tx where batch_id = %s and truck_id is null", (batch_id,)).fetchone()["n"]
        if n:
            ctx.warnings.append(f"{n} toll(s) aren't linked to a truck: add the transponder number to the truck in Admin → Trucks")

    def period(self, records):
        ds = [r["ts"].astimezone(r["ts"].tzinfo or CENTRAL).date() for r in records]
        return (min(ds), max(ds)) if ds else None


def link_trucks(conn) -> None:
    """Link tolls that had no truck yet. Also run before rule T1, so adding a transponder to a truck fixes past rows."""
    clean = "ltrim(regexp_replace(upper({}), '[^A-Z0-9]', '', 'g'), '0')"
    conn.execute(f"""
        update toll_tx x set truck_id = t.id from trucks t
         where x.truck_id is null and t.org_id = x.org_id
           and ((x.transponder <> '' and {clean.format('t.toll_transponder')} = x.transponder)
             or (x.plate is not null and {clean.format('t.plate')} = ltrim(x.plate, '0')))""")
