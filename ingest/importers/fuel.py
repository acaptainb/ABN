"""Fuel card exports (TCS, Mudflap). Matched to trucks through Admin → Fuel cards."""
from __future__ import annotations

from decimal import Decimal

from ..common import RowError, cents, last4, number, parse_dt
from ..timezones import tz_for
from .base import Importer
from .util import raw, truck_by_unit

FUEL_COLS = {
    "card": ["Card Number", "Card #", "Card", "Card No", "Card Last 4", "Last 4", "Card ID"],
    "date": ["Transaction Date", "Trans Date", "Date", "Posted Date", "Purchase Date", "Date/Time"],
    "time": ["Transaction Time", "Trans Time", "Time"],
    "merchant": ["Location Name", "Merchant", "Truck Stop", "Station", "Location", "Site Name", "Merchant Name"],
    "city": ["City", "Location City"],
    "state": ["State", "ST", "Location State"],
    "product": ["Item", "Product", "Product Description", "Fuel Type", "Description", "Item Description"],
    "gallons": ["Quantity", "Gallons", "Qty", "Units", "Volume"],
    "tractor_gal": ["Tractor Gallons", "Tractor Fuel Gallons", "Tractor Qty", "Truck Gallons"],
    "reefer_gal": ["Reefer Gallons", "Reefer Fuel Gallons", "Reefer Qty"],
    "ppu": ["PPU", "Unit Price", "Price Per Gallon", "Price", "Retail PPU"],
    "amount": ["Amount", "Total", "Total Amount", "Net Amount", "Amount Due", "Billed Amount", "Line Amount"],
    "odometer": ["Odometer", "Odo", "Hub Reading"],
    "lat": ["Latitude", "Lat"],
    "lon": ["Longitude", "Lon", "Lng"],
}


def product_of(v: str | None) -> str:
    s = (v or "").lower()
    if "def" in s or "exhaust" in s:
        return "def"
    if "reefer" in s or "rfr" in s:
        return "reefer"
    if "cash" in s or "advance" in s or "adv" in s:
        return "cash_advance"
    if any(k in s for k in ("diesel", "ulsd", "dsl", "fuel", "#2", "tractor")) or s == "":
        return "diesel"
    return "other"


class TcsImporter(Importer):
    source = "tcs"
    provider = "TCS"
    table = "fuel_tx"
    aliases = FUEL_COLS
    required = ["card", "date", "amount"]

    @staticmethod
    def card(m, row) -> str:
        """Last four of the card. "#unit" or "#driver" when the file has no card: never looks like a real card number."""
        v = m.get(row, "card")
        other = next((str(x).strip() for x in (m.get(row, "truck"), m.get(row, "driver")) if x not in (None, "")), None)
        return f"#{other}"[:24] if v in (None, "") and other else last4(v)

    def parse(self, m, row, ctx):
        state = str(m.get(row, "state") or "").strip().upper() or None
        ts = parse_dt(m.get(row, "date"), m.get(row, "time"))
        if ts is not None and (ts.hour, ts.minute, ts.second) != (0, 0, 0):
            ts = ts.replace(tzinfo=tz_for(state))      # receipts print the station's local time; a bare date stays a company-time date
        amt = cents(m.get(row, "amount"))
        if ts is None or amt is None:
            raise RowError("missing date or amount")
        product = product_of(m.get(row, "product"))
        gallons = number(m.get(row, "gallons"))
        if product == "diesel" and (gallons is None or gallons <= 0):
            raise RowError("diesel fill with no gallons")
        # One diesel sale can fill both tanks. Without a split in the file it all counts as tractor fuel (the database fills that in).
        tractor, reefer = (number(m.get(row, k)) if product == "diesel" else None for k in ("tractor_gal", "reefer_gal"))
        if reefer and tractor is None:
            tractor = gallons - reefer
        if not reefer:
            tractor = reefer = None
        elif tractor < 0 or abs(tractor + reefer - gallons) > Decimal("0.01"):
            raise RowError(f"tractor and reefer gallons ({tractor} + {reefer}) don't add up to {gallons}")
        lat, lon = number(m.get(row, "lat")), number(m.get(row, "lon"))
        return [dict(
            provider=self.provider, card_last4=self.card(m, row), ts=ts, merchant=m.get(row, "merchant"),
            city=(m.get(row, "city") or None), state=state, lat=lat, lon=lon, product=product,
            gallons=gallons, tractor_gal=tractor, reefer_gal=reefer, unit_price_cents=cents(m.get(row, "ppu")), amount_cents=amt, odometer=number(m.get(row, "odometer")),
            raw=raw(m, row),
        )]

    def period(self, records):
        ds = [r["ts"].date() for r in records]
        return (min(ds), max(ds)) if ds else None


class MudflapImporter(TcsImporter):
    source = "mudflap"
    provider = "Mudflap"
    aliases = {**FUEL_COLS, "amount": ["Total Paid", "Amount Paid", "Your Price Total", *FUEL_COLS["amount"]],
               "ppu": ["Your Price", "Discounted Price", *FUEL_COLS["ppu"]],
               "truck": ["Truck", "Truck Number", "Truck #", "Unit", "Unit Number", "Vehicle", "Tractor"], "driver": ["Driver", "Driver Name"]}
    required = ["date", "amount"]

    def mapping(self, rows, ctx):
        m = super().mapping(rows, ctx)
        if not m.missing and all(m.columns.get(k) is None for k in ("card", "truck", "driver")):
            m.missing.append("card (or truck or driver)")
        return m

    def parse(self, m, row, ctx):
        """Mudflap is paid in an app, so a row may name the truck or the driver instead of a card."""
        unit, driver = (str(m.get(row, k) or "").strip() for k in ("truck", "driver"))
        rec = super().parse(m, row, ctx)[0]
        truck = truck_by_unit(ctx, unit)
        person = ctx.conn.execute("select app.match_person(%s, null) id", (driver,)).fetchone()["id"] if driver else None
        if truck is None and person:
            r = ctx.conn.execute("""select truck_id from truck_assignments where person_id = %s and %s between start_date and coalesce(end_date, 'infinity') limit 1""",
                                 (person, rec["ts"].date())).fetchone()
            truck = r["truck_id"] if r else None
        return [{**rec, "truck_id": truck, "person_id": person}]
