"""Fuel card exports (TCS, Mudflap). Matched to trucks through Admin → Fuel cards."""
from __future__ import annotations

from ..common import RowError, cents, last4, number, parse_dt
from .base import Importer
from .util import raw

FUEL_COLS = {
    "card": ["Card Number", "Card #", "Card", "Card No", "Card Last 4", "Last 4", "Card ID"],
    "date": ["Transaction Date", "Trans Date", "Date", "Posted Date", "Purchase Date", "Date/Time"],
    "time": ["Transaction Time", "Trans Time", "Time"],
    "merchant": ["Location Name", "Merchant", "Truck Stop", "Station", "Location", "Site Name", "Merchant Name"],
    "city": ["City", "Location City"],
    "state": ["State", "ST", "Location State"],
    "product": ["Item", "Product", "Product Description", "Fuel Type", "Description", "Item Description"],
    "gallons": ["Quantity", "Gallons", "Qty", "Units", "Volume"],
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

    def parse(self, m, row, ctx):
        ts = parse_dt(m.get(row, "date"), m.get(row, "time"))
        amt = cents(m.get(row, "amount"))
        if ts is None or amt is None:
            raise RowError("missing date or amount")
        product = product_of(m.get(row, "product"))
        gallons = number(m.get(row, "gallons"))
        if product == "diesel" and (gallons is None or gallons <= 0):
            raise RowError("diesel fill with no gallons")
        lat, lon = number(m.get(row, "lat")), number(m.get(row, "lon"))
        return [dict(
            provider=self.provider, card_last4=last4(m.get(row, "card")), ts=ts, merchant=m.get(row, "merchant"),
            city=(m.get(row, "city") or None), state=(m.get(row, "state") or None), lat=lat, lon=lon, product=product,
            gallons=gallons, unit_price_cents=cents(m.get(row, "ppu")), amount_cents=amt, odometer=number(m.get(row, "odometer")),
            raw=raw(m, row),
        )]

    def period(self, records):
        ds = [r["ts"].date() for r in records]
        return (min(ds), max(ds)) if ds else None


class MudflapImporter(TcsImporter):
    source = "mudflap"
    provider = "Mudflap"
    aliases = {**FUEL_COLS, "amount": ["Total Paid", "Amount Paid", "Your Price Total", *FUEL_COLS["amount"]],
               "ppu": ["Your Price", "Discounted Price", *FUEL_COLS["ppu"]]}
