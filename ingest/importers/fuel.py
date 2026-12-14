"""Fuel card exports (TCS, Mudflap). Matched to trucks through Admin → Fuel cards."""
from __future__ import annotations

from decimal import Decimal

from ..common import CENTRAL, RowError, cents, last4, number, parse_dt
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
    "tractor_gal": ["Tractor Gallons", "Tractor Fuel Gallons", "Tractor Qty", "Truck Gallons", "Diesel Gallons", "Fuel Gallons", "Diesel Qty"],
    "reefer_gal": ["Reefer Gallons", "Reefer Fuel Gallons", "Reefer Qty"],
    "def_gal": ["DEF Gallons", "DEF Qty", "DEF Quantity"],
    "tractor_amt": ["Tractor Amount", "Tractor Fuel Amount", "Tractor Fuel Cost", "Tractor Cost", "Tractor Total", "Diesel Amount", "Diesel Cost", "Diesel Total", "Fuel Amount", "Fuel Cost"],
    "reefer_amt": ["Reefer Amount", "Reefer Fuel Amount", "Reefer Fuel Cost", "Reefer Cost", "Reefer Total"],
    "def_amt": ["DEF Amount", "DEF Cost", "DEF Total"],
    "cash_amt": ["Cash Advance", "Cash Advance Amount", "Cash Amount", "Cash"],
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

    def mapping(self, rows, ctx):
        m = super().mapping(rows, ctx)
        if "amount" in m.missing and m.columns.get("tractor_amt") is not None:
            m.missing.remove("amount")
        return m

    def parse(self, m, row, ctx):
        state = str(m.get(row, "state") or "").strip().upper() or None
        ts = parse_dt(m.get(row, "date"), m.get(row, "time"))
        if ts is not None and ts.tzinfo is CENTRAL and (ts.hour, ts.minute, ts.second) != (0, 0, 0):
            ts = ts.replace(tzinfo=tz_for(state))      # receipts print the station's local time; a bare date stays a company-time date
        if ts is None:
            raise RowError("missing date")
        same = dict(provider=self.provider, card_last4=self.card(m, row), ts=ts, merchant=m.get(row, "merchant"), city=(m.get(row, "city") or None), state=state,
                    lat=number(m.get(row, "lat")), lon=number(m.get(row, "lon")), odometer=number(m.get(row, "odometer")), raw=raw(m, row))
        wide = any(m.columns.get(k) is not None for k in ("tractor_amt", "reefer_amt", "def_amt"))
        return [{**same, **x} for x in (self.side_by_side(m, row) if wide else [self.one_product(m, row)])]

    @staticmethod
    def one_product(m, row) -> dict:
        amt = cents(m.get(row, "amount"))
        if amt is None:
            raise RowError("missing amount")
        product = product_of(m.get(row, "product"))
        # One diesel sale can fill both tanks. Without a split in the file it all counts as tractor fuel (the database fills that in).
        tractor, reefer = (number(m.get(row, k)) if product == "diesel" else None for k in ("tractor_gal", "reefer_gal"))
        gallons = number(m.get(row, "gallons"))
        if gallons is None and m.columns.get("gallons") is None and (tractor or reefer):
            gallons = (tractor or 0) + (reefer or 0)
        if product == "diesel" and (gallons is None or gallons == 0 or (gallons < 0) != (amt < 0)):      # both negative: money back for a fill
            raise RowError("diesel fill with no gallons")
        if reefer and tractor is None:
            tractor = gallons - reefer
        if not reefer:
            tractor = reefer = None
        else:
            q3 = Decimal("0.001")
            gallons, tractor, reefer = gallons.quantize(q3), tractor.quantize(q3), reefer.quantize(q3)
            if (gallons > 0 and (tractor < 0 or reefer < 0)) or (gallons < 0 and (tractor > 0 or reefer > 0)) or abs(tractor + reefer - gallons) > Decimal("0.01"):
                raise RowError(f"tractor and reefer gallons ({tractor} + {reefer}) don't add up to {gallons}")
        return dict(product=product, gallons=gallons, tractor_gal=tractor, reefer_gal=reefer, unit_price_cents=cents(m.get(row, "ppu")), amount_cents=amt)

    @staticmethod
    def side_by_side(m, row) -> list[dict]:
        """One line per stop, with the products in their own columns → one record per product. Together they are always the line's total."""
        out = []
        for product, gal, amt in (("diesel", "tractor_gal", "tractor_amt"), ("reefer", "reefer_gal", "reefer_amt"), ("def", "def_gal", "def_amt"), ("cash_advance", None, "cash_amt")):
            a, g = cents(m.get(row, amt)), number(m.get(row, gal)) if gal else None
            if not a:
                if g and product == "diesel":
                    raise RowError("diesel gallons without an amount")
                continue
            if product == "diesel" and not g:
                g = number(m.get(row, "gallons"))
            if product == "diesel" and not g:
                raise RowError("diesel fill with no gallons")
            if g and (g < 0) != (a < 0):
                raise RowError(f"{product} gallons and amount have opposite signs")
            out.append(dict(product=product, gallons=g, tractor_gal=None, reefer_gal=None, unit_price_cents=round(a / g) if g else None, amount_cents=a))
        total = cents(m.get(row, "amount"))
        rest = 0 if total is None else total - sum(x["amount_cents"] for x in out)
        if rest:                                          # fees, shop items, a discount on the whole receipt
            out.append(dict(product="other", gallons=None, tractor_gal=None, reefer_gal=None, unit_price_cents=None, amount_cents=rest))
        if not out:
            raise RowError("missing amount")
        return out

    def period(self, records):
        ds = [r["ts"].astimezone(CENTRAL).date() for r in records]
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
        recs = super().parse(m, row, ctx)
        rec = recs[0]
        truck = truck_by_unit(ctx, unit)
        person = ctx.conn.execute("select app.match_person(%s, null) id", (driver,)).fetchone()["id"] if driver else None
        if truck is None and person:
            r = ctx.conn.execute("""select truck_id from truck_assignments where person_id = %s and %s between start_date and coalesce(end_date, 'infinity') limit 1""",
                                 (person, rec["ts"].astimezone(CENTRAL).date())).fetchone()
            truck = r["truck_id"] if r else None
        return [{**r, "truck_id": truck, "person_id": person} for r in recs]
