"""Loads: Amazon Relay trips CSV, Relay invoices, and a simple broker/ABN template (§8.3)."""
from __future__ import annotations

import re
from datetime import datetime

from .. import names
from ..common import CENTRAL, RowError, cents, number, parse_date
from .base import Context, Importer
from .util import raw, truck_by_unit

LOAD_COLS = {
    "trip_id": ["Trip ID", "Trip Id", "TripID", "Tour ID", "Trip"],
    "load_id": ["Load ID", "Load Id", "LoadID", "VRID", "Block ID"],
    "loads": ["Loads", "Load Count", "Load(s)", "Number of Loads"],
    "status": ["Trip Stage", "Status", "Trip Status", "Load Status", "Stage"],
    "pu_date": ["Start Date", "Pickup Date", "PU Date", "Trip Start Date", "Stop 1 Planned Arrival Date", "Actual Start Date", "Date"],
    "del_date": ["End Date", "Delivery Date", "DEL Date", "Trip End Date", "Actual End Date"],
    "route": ["Facility Sequence", "Route", "Lane"],
    "origin": ["Origin", "Origin City", "Stop 1", "Pickup City", "Shipper City"],
    "origin_state": ["Origin State", "Pickup State", "Shipper State"],
    "dest": ["Destination", "Destination City", "Final Stop", "Delivery City", "Consignee City"],
    "dest_state": ["Destination State", "Delivery State", "Consignee State"],
    "miles": ["Estimate Distance", "Distance", "Miles", "Total Distance", "Loaded Miles", "Distance (mi)"],
    "revenue": ["Estimated Cost", "Total Pay", "Trip Pay", "Payout", "Rate", "Linehaul", "Total Rate", "Amount", "Revenue", "Total"],
    "driver": ["Driver Name", "Driver", "Drivers", "Driver 1"],
    "truck": ["Tractor/Vehicle ID", "Tractor", "Truck", "Unit", "Vehicle ID", "Power Unit", "Truck #"],
    "invoice": ["Invoice", "Invoice ID", "Invoice Number"],
}


def city_state(v: str | None) -> tuple[str | None, str | None]:
    if not v:
        return None, None
    s = str(v).strip()
    m = re.match(r"^(.*?),\s*([A-Z]{2})\b", s)
    if m:
        return m.group(1).strip().title(), m.group(2)
    return s, None


def status_of(stage: str | None, revenue_cents: int) -> str:
    s = (stage or "").lower()
    if "tonu" in s or "not used" in s:
        return "tonu"
    if "cancel" in s or "reject" in s:
        return "canceled_paid" if revenue_cents > 0 else "canceled_unpaid"
    return "completed"


class RelayImporter(Importer):
    source = "relay"
    table = "loads"
    aliases = LOAD_COLS
    required = ["trip_id", "pu_date"]
    needs_entity = True

    def parse(self, m, row, ctx: Context):
        trip = m.get(row, "trip_id")
        if not trip:
            raise RowError("missing trip id")
        pu = parse_date(m.get(row, "pu_date"))
        if not pu:
            raise RowError("missing pickup date")
        rev = cents(m.get(row, "revenue")) or 0
        if rev < 0:
            raise RowError("negative revenue")
        loads = m.get(row, "loads")
        n_loads = None
        if loads:
            mm = re.search(r"(\d+)\s*/\s*(\d+)", str(loads))
            n_loads = int(mm.group(2)) if mm else (int(number(loads)) if number(loads) else None)
        o, os_ = city_state(m.get(row, "origin"))
        d, ds = city_state(m.get(row, "dest"))
        if m.get(row, "route") and not (o and d):
            stops = re.split(r"\s*(?:->|→|>)\s*", str(m.get(row, "route")))
            if not o:
                o, os_ = city_state(stops[0])
            if not d:
                d, ds = city_state(stops[-1])
        status = status_of(m.get(row, "status"), rev)
        rec = dict(
            source=self.source, entity_id=ctx.entity_id, trip_id=str(trip), load_id=str(m.get(row, "load_id") or ""),
            load_count_in_trip=n_loads, pu_date=pu, del_date=parse_date(m.get(row, "del_date")),
            origin_city=o, origin_state=m.get(row, "origin_state") or os_, dest_city=d, dest_state=m.get(row, "dest_state") or ds,
            loaded_miles=number(m.get(row, "miles")), revenue_cents=rev, status=status,
            rate_verified=(n_loads or 1) <= 1,   # single-load trips are safe from the CSV (§8.3)
            dispatched_name=m.get(row, "driver"), truck_id=truck_by_unit(ctx, m.get(row, "truck")), raw=raw(m, row),
        )
        if (n_loads or 1) > 1 and rev == 0:
            ctx.warnings.append(f"Trip {trip}: multi-load trip with no base rate in the CSV — import the Relay invoice to verify it.")
        return [rec]

    def period(self, records):
        ds = [r["pu_date"] for r in records if r.get("pu_date")]
        return (min(ds), max(ds)) if ds else None


class ManualLoadsImporter(RelayImporter):
    """Broker / ABN loads from a spreadsheet: load #, broker, dates, cities, miles, rate, truck, driver, status.
    New brokers are added as customers, so the loads can be invoiced. Loads that aren't finished yet land on the dispatch board."""
    source = "broker"
    aliases = {**LOAD_COLS, "trip_id": ["Broker Ref", "Reference", "Ref", "Load #", "Load Number", "PRO", "Trip ID", "Load ID"],
               "load_id": ["Sub Load", "Leg"],
               "broker": ["Broker", "Broker Name", "Customer", "Customer Name", "Bill To", "Company"], "mc": ["MC", "MC #", "MC Number", "Broker MC"]}

    def parse(self, m, row, ctx):
        r = super().parse(m, row, ctx)[0]
        today = datetime.now(CENTRAL).date()
        pu, de = r["pu_date"], r["del_date"] or r["pu_date"]
        stage = "cancelled" if r["status"].startswith("canceled") else "completed" if de < today or r["status"] == "tonu" else "in_transit" if pu < today else "assigned" if r["truck_id"] else "new"
        if not r["revenue_cents"] and r["status"] == "completed":
            ctx.warnings.append(f"Load {r['trip_id']}: no rate in the file.")
        unit = m.get(row, "truck")
        if unit not in (None, "") and r["truck_id"] is None and unit not in ctx.cache.setdefault("unknown_trucks", set()):
            ctx.cache["unknown_trucks"].add(unit)
            ctx.warnings.append(f"Truck {unit} isn't in ABN yet. Add it in Admin → Trucks first, or fix it on the load afterwards.")
        return [{**r, "source": "broker", "rate_verified": True, "load_number": r["trip_id"], "dispatch_status": stage,
                 "broker": str(m.get(row, "broker") or "").strip() or None, "mc": re.sub(r"\D", "", str(m.get(row, "mc") or "")) or None}]

    def insert(self, ctx, rec, batch_id):
        rec = dict(rec)
        name, mc = rec.pop("broker"), rec.pop("mc")
        same = ctx.conn.execute("select source from valid_loads where load_number = %s and source not in ('broker', 'relay') limit 1", (rec["load_number"],)).fetchone()
        if same:
            raise RowError(f"load {rec['load_number']} is already in ABN (entered in dispatch or from email), so it was not added twice")
        if name:
            rec["customer_id"] = self.customer(ctx, name, mc)
        if not super().insert(ctx, rec, batch_id):
            return False
        if rec["dispatch_status"] not in ("completed", "cancelled"):
            ctx.conn.execute("""insert into load_stops (load_id, seq, kind, city, state)
                                select l.id, v.seq, v.kind, v.city, v.state from loads l cross join (values (1, 'pickup', %s::text, %s::text), (2, 'delivery', %s::text, %s::text)) v(seq, kind, city, state)
                                 where l.batch_id = %s and l.load_number = %s and l.load_id = %s and v.city is not null""",
                             (rec["origin_city"], rec["origin_state"], rec["dest_city"], rec["dest_state"], batch_id, rec["load_number"], rec["load_id"]))
        return True

    @staticmethod
    def customer(ctx, name: str, mc: str | None) -> int:
        key = ("customer", name.lower(), mc)
        if key not in ctx.cache:
            saved = ctx.cache.setdefault("customers", None) or names.saved(ctx.conn)
            ctx.cache["customers"] = saved
            r, near = names.find(saved, name, mc)
            if not r:
                r = ctx.conn.execute("insert into customers (name, kind, mc) values (%s, 'broker', %s) returning id, name, mc", (name, mc)).fetchone()
                saved.append(r)
                ctx.warnings.append(f"New customer: {name}. After the import, check its payment terms and billing email in Admin → Customers."
                                    + (f" It looks like {' or '.join(c['name'] for c in near)}: merge them if it's the same company." if near else ""))
            ctx.cache[key] = r["id"]
        return ctx.cache[key]


class RelayInvoiceImporter(Importer):
    """Relay invoice: verifies trip rates (§8.3). Doesn't add revenue rows unless the CSV had none."""
    source = "relay_invoice"
    table = "loads"
    aliases = {"trip_id": LOAD_COLS["trip_id"], "load_id": LOAD_COLS["load_id"],
               "amount": ["Amount", "Total", "Invoice Amount", "Trip Total", "Total Amount", "Payout"],
               "invoice": LOAD_COLS["invoice"]}
    required = ["trip_id", "amount"]

    def parse(self, m, row, ctx):
        trip = m.get(row, "trip_id")
        amt = cents(m.get(row, "amount"))
        if not trip or amt is None:
            raise RowError("missing trip id or amount")
        return [{"trip_id": str(trip), "load_id": str(m.get(row, "load_id") or ""), "amount": amt, "invoice": m.get(row, "invoice")}]

    def insert(self, ctx, rec, batch_id):
        trips = ctx.cache.setdefault("trips", {})
        t = trips.setdefault(rec["trip_id"], {"amount": 0, "invoice": rec["invoice"]})
        t["amount"] += rec["amount"]
        return True

    def finish(self, ctx, batch_id, records):
        for trip, t in ctx.cache.get("trips", {}).items():
            loads = ctx.conn.execute(
                "select id, revenue_cents, load_id from valid_loads where source = 'relay' and trip_id = %s order by id", (trip,)).fetchall()
            if not loads:
                ctx.warnings.append(f"Trip {trip} is on the invoice ({t['amount'] / 100:,.2f}) but not in any imported trips CSV.")
                continue
            total = sum(l["revenue_cents"] for l in loads)
            if total == t["amount"]:
                ctx.conn.execute("update loads set rate_verified = true, invoice_ref = %s where source = 'relay' and trip_id = %s", (t["invoice"], trip))
            elif total == 0 and len(loads) == 1 and t["amount"] >= 0:
                # Corrections are new rows that reference what they correct (§5.3)
                src = ctx.conn.execute("select * from loads where id = %s", (loads[0]["id"],)).fetchone()
                ctx.conn.execute(
                    """insert into loads (batch_id, source, entity_id, truck_id, trip_id, load_id, load_count_in_trip, pu_date, del_date,
                         origin_city, origin_state, dest_city, dest_state, loaded_miles, revenue_cents, status, rate_verified, invoice_ref,
                         dispatched_name, person_id, corrects_id)
                       values (%s,'relay',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,true,%s,%s,%s,%s)""",
                    (batch_id, src["entity_id"], src["truck_id"], src["trip_id"], src["load_id"] + "#invoice", src["load_count_in_trip"],
                     src["pu_date"], src["del_date"], src["origin_city"], src["origin_state"], src["dest_city"], src["dest_state"],
                     src["loaded_miles"], t["amount"], src["status"] if src["status"] != "canceled_unpaid" else "canceled_paid",
                     t["invoice"], src["dispatched_name"], src["person_id"], src["id"]))
                ctx.warnings.append(f"Trip {trip}: rate taken from the invoice ({t['amount'] / 100:,.2f}).")
            else:
                ctx.warnings.append(f"Trip {trip}: trips CSV says {total / 100:,.2f} but invoice says {t['amount'] / 100:,.2f} — check it.")
