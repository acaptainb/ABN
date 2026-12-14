"""ELD mileage / IFTA exports: miles per truck per state per period.

Works with one line per truck and state, and with one line per truck and a column for every state. The period may be in date columns
or only in the title above the table ("10/01/2026 - 12/31/2026", "Q4 2026", "October 2026").
"""
from __future__ import annotations

import re
from datetime import date, timedelta

from ..common import Mapping, RowError, norm, number, parse_date
from .base import Importer
from .util import truck_by_unit

ELD_COLS = {
    "truck": ["Vehicle", "Vehicle ID", "Unit", "Truck", "Unit Number", "Vehicle Name", "Vehicle Number", "Truck Number", "Truck #", "Unit #", "Vehicle No", "Device", "Device ID", "Asset", "Asset Name",
              "Power Unit", "Tractor"],
    "state": ["State", "Jurisdiction", "ST", "State/Province", "State Name", "Region"],
    "miles": ["Miles", "Total Miles", "Distance", "Distance (mi)", "Distance (miles)", "Total Distance", "Total Distance (mi)", "Mileage", "Miles Driven", "Driven Miles", "Taxable Miles"],
    "start": ["Start Date", "From", "Period Start", "Date From", "From Date", "Start", "Date"],
    "end": ["End Date", "To", "Period End", "Date To", "To Date", "End"],
}

NAMES = """Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,District of Columbia DC,Florida FL,Georgia GA,Hawaii HI,Idaho ID,
Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,
Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,
South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY,Alberta AB,British Columbia BC,Manitoba MB,New Brunswick NB,
Newfoundland and Labrador NL,Nova Scotia NS,Ontario ON,Prince Edward Island PE,Quebec QC,Saskatchewan SK"""
STATES = {norm(x.rsplit(" ", 1)[0]): x.rsplit(" ", 1)[1] for x in NAMES.replace("\n", "").split(",")}
CODES = set(STATES.values())
_DAY = r"(?:\d{1,2}/\d{1,2}/\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4})"
MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]


def state_code(v) -> str | None:
    """"Illinois", "IL", "US-IL", "IL - Illinois" → IL. None when it isn't a state or province."""
    s = str(v or "").strip()
    if norm(s) in STATES:
        return STATES[norm(s)]
    s = re.sub(r"(?i)\s*\(?\b(?:miles|mi)\b\.?\)?$", "", re.sub(r"(?i)^(?:us|usa|ca)[-_ ](?=[a-z]{2}$)", "", s)).strip()      # "IL Miles", "US-IL"
    if s.upper() in CODES:
        return s.upper()
    if norm(s) in STATES:
        return STATES[norm(s)]
    m = re.fullmatch(r"([A-Za-z]{2})\s*[-–(]\s*([A-Za-z ]+)\)?|([A-Za-z ]+?)\s*[-–(]\s*([A-Za-z]{2})\)?", s)
    if m:
        code, name = (m.group(1), m.group(2)) if m.group(1) else (m.group(4), m.group(3))
        if STATES.get(norm(name)) == code.upper():
            return code.upper()
    return None


def month_end(d: date) -> date:
    return (d.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)


def title_period(rows: list[list]) -> tuple[date, date] | None:
    """The period named in the lines above the table."""
    text = " ".join(str(c) for r in rows for c in r if c not in (None, ""))
    m = re.search(rf"({_DAY})\s*(?:-|–|—|to|through|thru)\s*({_DAY})", text, re.I) or re.search(rf"(?:from|start)\D{{0,12}}({_DAY}).{{0,30}}?(?:to|end)\D{{0,12}}({_DAY})", text, re.I)
    if m:
        a, b = parse_date(m.group(1)), parse_date(m.group(2))
        return (a, b) if a <= b else None
    m = re.search(r"\bQ([1-4])\W{0,3}(20\d\d)\b", text, re.I) or re.search(r"\b([1-4])(?:st|nd|rd|th) quarter\W{0,4}(20\d\d)\b", text, re.I)
    if m:
        a = date(int(m.group(2)), int(m.group(1)) * 3 - 2, 1)
        return a, month_end(a.replace(month=a.month + 2))
    m = re.search(r"\b(20\d\d)\W{0,3}Q([1-4])\b", text, re.I)
    if m:
        a = date(int(m.group(1)), int(m.group(2)) * 3 - 2, 1)
        return a, month_end(a.replace(month=a.month + 2))
    m = re.search(r"\b(" + "|".join(MONTHS) + r")[a-z]*\.? (20\d\d)\b", text, re.I)
    if m:
        a = date(int(m.group(2)), MONTHS.index(m.group(1).lower()) + 1, 1)
        return a, month_end(a)
    return None


class EldImporter(Importer):
    source = "eld"
    table = "eld_miles"
    aliases = ELD_COLS
    required = ["truck", "state", "miles", "start"]

    def mapping(self, rows, ctx):
        m = super().mapping(rows, ctx)
        # One column per state: the header line is the one with the most state names
        best = max(range(min(len(rows), 25)), key=lambda i: sum(state_code(c) is not None for c in rows[i]), default=None)
        if best is not None and m.columns.get("state") is None:
            headers = [str(c or "").strip() for c in rows[best]]
            cells = [norm(h) for h in headers]
            cols = {k: next((cells.index(norm(a)) for a in al if norm(a) in cells), None) for k, al in ELD_COLS.items()}
            used = {v for v in cols.values() if v is not None}
            wide = {i: state_code(c) for i, c in enumerate(rows[best]) if i not in used and state_code(c)}
            if len(set(wide.values())) >= 2:
                m = Mapping({**cols, "state": None, "miles": None}, headers, best, [k for k in ("truck", "start") if cols[k] is None])
                ctx.cache["states"] = wide
        if "start" in m.missing:
            ctx.cache["period"] = title_period(rows[:m.header_row])
            if ctx.cache["period"]:
                m.missing.remove("start")
            else:
                m.missing[m.missing.index("start")] = "start date (or a line above the table with the period, like 10/01/2026 - 12/31/2026)"
        return m

    def parse(self, m, row, ctx):
        unit = m.get(row, "truck")
        if unit in (None, ""):
            raise RowError("no vehicle on this row")
        if re.match(r"(?i)^(grand |sub ?)?totals?\b|^all vehicles|^fleet", str(unit).strip()):
            return []
        truck = truck_by_unit(ctx, unit)
        if not truck:
            raise RowError(f"vehicle {str(unit)!r} isn't linked to a truck (set the ELD device ID in Admin → Trucks)")
        if m.columns.get("start") is None:
            start, end = ctx.cache["period"]
        else:
            start = parse_date(m.get(row, "start"))
            end = parse_date(m.get(row, "end")) or start
        if start is None:
            raise RowError("missing date")
        if end < start:
            raise RowError(f"the period ends ({end}) before it starts ({start})")
        base = dict(truck_id=truck, period_start=start, period_end=end)
        if ctx.cache.get("states"):
            got = [(code, number(row[i]) if i < len(row) else None) for i, code in ctx.cache["states"].items()]
            if any(x is not None and x < 0 for _, x in got):
                raise RowError("negative miles")
            return [{**base, "state": code, "miles": x} for code, x in got if x]
        miles = number(m.get(row, "miles"))
        if miles is None or miles < 0:
            raise RowError("missing miles")
        name = str(m.get(row, "state") or "").strip()
        if re.match(r"(?i)^(grand |sub ?)?totals?\b|^all\b", name):      # would count the truck's miles a second time
            return []
        code = state_code(name)
        if not code:
            raise RowError(f"{name!r} isn't a state" if name else "missing state")
        return [{**base, "state": code, "miles": miles}]

    def insert(self, ctx, rec, batch_id):
        """Several lines for the same truck, state and days in one file (one per trip) add up. The same period from an earlier file is a duplicate,
        and one that overlaps an earlier file differently (a month, then its quarter) is refused: it would count miles twice."""
        key = (rec["truck_id"], rec["period_start"], rec["period_end"])
        if key not in ctx.cache:
            ctx.cache[key] = ctx.conn.execute(
                """select e.period_start a, e.period_end b, t.unit_no from eld_miles e join trucks t on t.id = e.truck_id
                    where e.truck_id = %s and e.void_key = 0 and e.batch_id is distinct from %s and e.period_start <= %s and e.period_end >= %s
                      and (e.period_start, e.period_end) <> (%s, %s) limit 1""", (rec["truck_id"], batch_id, rec["period_end"], rec["period_start"], rec["period_start"], rec["period_end"])).fetchone()
        o = ctx.cache[key]
        if o:
            raise RowError(f"truck {o['unit_no']} already has ELD miles for {o['a']:%b %d} – {o['b']:%b %d, %Y}, which overlaps this. Void that import first if this file replaces it")
        cur = ctx.conn.execute(
            """insert into eld_miles (batch_id, truck_id, period_start, period_end, state, miles) values (%s,%s,%s,%s,%s,%s)
               on conflict (org_id, truck_id, period_start, period_end, state, void_key) do update set miles = eld_miles.miles + excluded.miles
                  where eld_miles.batch_id = excluded.batch_id returning id""",
            (batch_id, rec["truck_id"], rec["period_start"], rec["period_end"], rec["state"], rec["miles"]))
        return cur.fetchone() is not None

    def period(self, records):
        return (min(r["period_start"] for r in records), max(r["period_end"] for r in records)) if records else None
