"""Panda ELD mileage / IFTA export: miles per truck per state per period."""
from __future__ import annotations

from ..common import RowError, number, parse_date
from .base import Importer
from .util import truck_by_unit

ELD_COLS = {
    "truck": ["Vehicle", "Vehicle ID", "Unit", "Truck", "Unit Number", "Vehicle Name", "Device", "Device ID", "Asset"],
    "state": ["State", "Jurisdiction", "ST"],
    "miles": ["Miles", "Total Miles", "Distance", "Distance (mi)", "Taxable Miles", "Mileage"],
    "start": ["Start Date", "From", "Period Start", "Date From", "Date"],
    "end": ["End Date", "To", "Period End", "Date To"],
}


class EldImporter(Importer):
    source = "eld"
    table = "eld_miles"
    aliases = ELD_COLS
    required = ["truck", "state", "miles", "start"]

    def parse(self, m, row, ctx):
        unit = m.get(row, "truck")
        truck = truck_by_unit(ctx, unit)
        if not truck:
            raise RowError(f"vehicle {unit!r} isn't linked to a truck (set the ELD device ID in Admin → Trucks)")
        start = parse_date(m.get(row, "start"))
        end = parse_date(m.get(row, "end")) or start
        miles = number(m.get(row, "miles"))
        if miles is None or miles < 0:
            raise RowError("missing miles")
        state = str(m.get(row, "state") or "").strip().upper()[:3]
        if not state:
            raise RowError("missing state")
        return [dict(truck_id=truck, period_start=start, period_end=end, state=state, miles=miles)]

    def insert(self, ctx, rec, batch_id):
        cur = ctx.conn.execute(
            """insert into eld_miles (batch_id, truck_id, period_start, period_end, state, miles) values (%s,%s,%s,%s,%s,%s)
               on conflict (org_id, truck_id, period_start, period_end, state) do nothing returning id""",
            (batch_id, rec["truck_id"], rec["period_start"], rec["period_end"], rec["state"], rec["miles"]))
        return cur.fetchone() is not None

    def period(self, records):
        return (min(r["period_start"] for r in records), max(r["period_end"] for r in records)) if records else None
