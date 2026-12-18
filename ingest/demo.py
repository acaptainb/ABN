"""Fill a separate DEMO database with fake but realistic data, for design review, testing and sales demos.

Never run this against the real database. Everything it creates is labeled DEMO.

  python -m ingest.demo --trucks 12 --days 90          # normal demo
  python -m ingest.demo --trucks 50 --days 1095         # load test (3 years)
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import random
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row

CT = ZoneInfo("America/Chicago")


def arrival_if_past(when: datetime | None, now: datetime) -> datetime | None:
    """Drop an arrival that has not happened yet. A future stamp shows up as a negative wait."""
    if when is None or when > now:
        return None
    return when
CITIES = [  # city, state, lat, lon
    ("Joliet", "IL", 41.525, -88.082), ("Chicago", "IL", 41.878, -87.630), ("Indianapolis", "IN", 39.768, -86.158),
    ("Columbus", "OH", 39.961, -82.999), ("Dallas", "TX", 32.777, -96.797), ("Houston", "TX", 29.760, -95.370),
    ("Memphis", "TN", 35.150, -90.049), ("Nashville", "TN", 36.163, -86.781), ("Atlanta", "GA", 33.749, -84.388),
    ("Kansas City", "MO", 39.100, -94.579), ("St. Louis", "MO", 38.627, -90.199), ("Denver", "CO", 39.739, -104.990),
    ("Omaha", "NE", 41.257, -95.935), ("Oklahoma City", "OK", 35.468, -97.516), ("Little Rock", "AR", 34.746, -92.290),
    ("Louisville", "KY", 38.253, -85.759), ("Detroit", "MI", 42.331, -83.046), ("Minneapolis", "MN", 44.978, -93.265),
    ("Charlotte", "NC", 35.227, -80.843), ("Phoenix", "AZ", 33.448, -112.074),
]
FIRST = ["James", "Robert", "Michael", "David", "Daniel", "Anthony", "Mark", "Steven", "Kevin", "Brian", "Jason", "Eric", "Ryan", "Aaron",
         "Luis", "Carlos", "Ivan", "Sergei", "Alex", "Omar", "Victor", "Andre", "Marcus", "Derek"]
LAST = ["Walker", "Hughes", "Price", "Bennett", "Coleman", "Ward", "Foster", "Reyes", "Morales", "Petrov", "Novak", "Hayes", "Sims", "Grant",
        "Doyle", "Keller", "Bishop", "Lowe", "Hart", "Shaw"]
BROKERS = ["DEMO Summit Logistics", "DEMO Prairie Freight Brokers", "DEMO Blue Line Transport", "DEMO Keystone Brokerage",
           "DEMO Northstar Freight", "DEMO Redwood Logistics"]


def miles_between(a, b) -> float:
    from math import asin, cos, radians, sin, sqrt
    la1, lo1, la2, lo2 = map(radians, (a[2], a[3], b[2], b[3]))
    h = sin((la2 - la1) / 2) ** 2 + cos(la1) * cos(la2) * sin((lo2 - lo1) / 2) ** 2
    return 2 * 3958.8 * asin(sqrt(h)) * 1.18   # road ≈ 18% longer than straight line


def scrypt_hash(pw: str) -> str:
    salt = os.urandom(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=16384, r=8, p=1, dklen=64)
    return f"scrypt${base64.b64encode(salt).decode()}${base64.b64encode(h).decode()}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--trucks", type=int, default=12)
    ap.add_argument("--days", type=int, default=90)
    ap.add_argument("--password", required=True)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()
    url = os.environ["DEMO_ADMIN_URL"]          # superuser connection to abn_demo (bootstrap only)
    app_url = os.environ["DEMO_APP_URL"]        # abn_app connection to abn_demo
    if "abn_demo" not in url or "abn_demo" not in app_url:
        raise SystemExit("Refusing: the demo generator only runs against a database named abn_demo")
    rnd = random.Random(a.seed)

    with psycopg.connect(url, autocommit=True) as su:
        uid = su.execute("select app.bootstrap_admin('DEMO Trucking Co', 'Demo Owner', 'owner@demo.abn.test', %s)", (scrypt_hash(a.password),)).fetchone()[0]

    with psycopg.connect(app_url, row_factory=dict_row) as c:
        c.execute("select set_config('app.user_id', %s, false)", (str(uid),))
        x = lambda sql, *p: c.execute(sql, p)
        one = lambda sql, *p: c.execute(sql, p).fetchone()

        e1 = one("insert into entities (name, short_name, tonu_enabled, usdot, mc, address, phone) values ('DEMO Freight LLC','DEMO Freight',true,'0000001','MC-000001','100 Demo Way, Joliet, IL','(555) 010-0100') returning id")["id"]
        e2 = one("insert into entities (name, short_name, usdot, mc, address) values ('DEMO Reefer LLC','DEMO Reefer','0000002','MC-000002','200 Demo Way, Joliet, IL') returning id")["id"]
        tiers = {r["code"]: r["id"] for r in c.execute("select id, code from pay_tiers").fetchall()}
        cust = [one("insert into customers (name, kind, mc, payment_terms_days, contact_name, email) values (%s,'broker',%s,%s,%s,%s) returning id",
                    b, f"MC-9{i:05d}", rnd.choice([15, 30, 30, 45]), f"{rnd.choice(FIRST)} {rnd.choice(LAST)}", f"ops{i}@demo.abn.test")["id"] for i, b in enumerate(BROKERS)]
        amazon = one("insert into customers (name, kind, payment_terms_days) values ('DEMO Amazon Relay','amazon',14) returning id")["id"]

        today = datetime.now(CT).date()
        start = today - timedelta(days=a.days)
        trucks, people = [], []
        for i in range(a.trucks):
            owner = i % 2 == 0
            ent = e1 if i % 3 else e2
            t = one("""insert into trucks (unit_no, entity_id, ownership, tank_capacity_gal, eld_device_id, gps_device_id, in_service_date, make, model, year, vin, plate, plate_state,
                                           registration_expires, insurance_expires, inspection_expires, odometer, odometer_at)
                       values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'IL',%s,%s,%s,%s,%s) returning id""",
                    f"{101 + i}", ent, "owner_op" if owner else "company", rnd.choice([150, 200, 240]), f"ELD-{101 + i}", f"GPS-{101 + i}",
                    start - timedelta(days=400), rnd.choice(["Freightliner", "Volvo", "Kenworth", "Peterbilt", "International"]),
                    rnd.choice(["Cascadia", "VNL 760", "T680", "579", "LT"]), rnd.choice([2020, 2021, 2022, 2023, 2024]),
                    f"DEMO{rnd.randrange(10**12):013d}", f"D{rnd.randrange(10**5):05d}",
                    today + timedelta(days=rnd.randint(-5, 330)), today + timedelta(days=rnd.randint(10, 360)), today + timedelta(days=rnd.randint(20, 365)),
                    rnd.randint(180_000, 720_000), today)["id"]
            team = (not owner) and i % 5 == 1
            seats = ["team_a", "team_b"] if team else ["solo"]
            for seat in seats:
                p = one("""insert into people (full_name, role, entity_id, hire_date, phone, license_number, license_state, license_class, license_expires, medical_card_expires, employment_type)
                           values (%s,%s,%s,%s,%s,%s,'IL','A',%s,%s,%s) returning id""",
                        f"{rnd.choice(FIRST)} {rnd.choice(LAST)} (demo)", "owner" if owner else "driver", ent, start - timedelta(days=300),
                        f"(555) 01{rnd.randint(0, 9)}-{rnd.randint(1000, 9999)}", f"DL{rnd.randrange(10**8):08d}",
                        today + timedelta(days=rnd.randint(15, 900)), today + timedelta(days=rnd.randint(-3, 500)),
                        "owner_operator" if owner else "company_driver")["id"]
                tier = tiers["owner_std"] if owner else (tiers["team_std"] if team else tiers["solo_std"])
                x("insert into truck_assignments (truck_id, person_id, seat, pay_tier_id, start_date) values (%s,%s,%s,%s,%s)", t, p, seat, tier, start - timedelta(days=300))
                people.append(p)
            x("insert into fuel_cards (provider, last4, truck_id, person_id, start_date) values ('TCS', %s, %s, %s, %s)", f"{1000 + i:04d}", t, people[-1], start - timedelta(days=300))
            if owner:
                x("insert into recurring_costs (truck_id, type, amount_cents, frequency, charge_to, start_date) values (%s,'insurance',%s,'per_period','owner',%s)", t, rnd.choice([42000, 45000, 48000]), start - timedelta(days=300))
                x("insert into recurring_costs (truck_id, type, amount_cents, frequency, charge_to, start_date) values (%s,'truck_payment',%s,'monthly','owner',%s)", t, rnd.choice([240000, 265000, 290000]), start - timedelta(days=285))
                x("insert into recurring_costs (truck_id, type, amount_cents, frequency, charge_to, start_date) values (%s,'ifta_eld',%s,'per_period','owner',%s)", t, 3500, start - timedelta(days=300))
            trucks.append({"id": t, "ent": ent, "owner": owner, "pos": rnd.choice(CITIES), "driver": people[-1], "tank": 200, "mpg": rnd.uniform(6.0, 7.4)})
        if trucks:
            x("update trucks set status = 'maintenance' where id = %s", trucks[-1]["id"])

        acct = one("insert into bank_accounts (institution, nickname, last4, entity_id, kind) values ('DEMO Bank','Operating','0001',%s,'checking') returning id", e1)["id"]
        batch = one("insert into import_batches (source, filename, sha256, account_id, imported_by) values ('bank','demo-bank.csv',%s,%s,%s) returning id",
                    hashlib.sha256(os.urandom(8)).hexdigest(), acct, uid)["id"]
        cats = {r["name"]: r["id"] for r in c.execute("select id, name from categories").fetchall()}

        # ── loads with stops, fuel, ELD miles ──
        n_load = 0
        now = datetime.now(CT)
        for tr in trucks[:-1]:
            day = start + timedelta(days=rnd.randint(0, 3))
            while day < today + timedelta(days=3):
                o = tr["pos"]
                d = rnd.choice([cc for cc in CITIES if cc != o])
                miles = max(120, miles_between(o, d))
                days = max(1, round(miles / 520))
                rpm = rnd.uniform(1.9, 3.4)
                rev = int(miles * rpm * 100)
                pu = datetime.combine(day, time(rnd.choice([6, 8, 10, 13]), 0), CT)
                de = pu + timedelta(days=days, hours=rnd.choice([0, 2, 4]))
                relay = tr["ent"] == e1 and rnd.random() < 0.45
                customer = amazon if relay else rnd.choice(cust)
                if de.date() < today - timedelta(days=1):
                    st = "completed"
                elif pu.date() > today:
                    st = "assigned"
                else:
                    st = rnd.choice(["in_transit", "picked_up", "at_delivery", "dispatched"])
                n_load += 1
                lid = one("""insert into loads (source, trip_id, load_id, load_number, customer_id, entity_id, truck_id, person_id, pu_date, del_date,
                                                origin_city, origin_state, dest_city, dest_state, loaded_miles, revenue_cents, status, dispatch_status,
                                                rate_verified, equipment, delivered_at, completed_at, dispatcher_id)
                             values ('dispatch', %s, '', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'completed', %s, true, %s, %s, %s, %s) returning id""",
                          f"DM{n_load:05d}", f"DM{n_load:05d}", customer, tr["ent"], tr["id"], tr["driver"], pu.date(), de.date(),
                          o[0], o[1], d[0], d[1], round(miles), rev, st, "Reefer 53'" if tr["ent"] == e2 else "Dry van 53'",
                          de if st == "completed" else None, de + timedelta(hours=6) if st == "completed" else None, uid)["id"]
                arr_p = arrival_if_past(pu + timedelta(minutes=rnd.randint(-40, 90)), now) if st not in ("assigned", "dispatched") else None
                arr_d = arrival_if_past(de + timedelta(minutes=rnd.randint(-60, 150)), now) if st == "completed" or st == "at_delivery" else None
                x("""insert into load_stops (load_id, seq, kind, facility, city, state, lat, lon, appt_start, appt_end, arrived_at, departed_at, arrival_source)
                     values (%s,1,'pickup',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""", lid, f"DEMO DC {o[0]}", o[0], o[1], o[2], o[3], pu, pu + timedelta(hours=2),
                  arr_p, arr_p + timedelta(hours=1, minutes=30) if arr_p else None, "gps" if arr_p else None)
                x("""insert into load_stops (load_id, seq, kind, facility, city, state, lat, lon, appt_start, appt_end, arrived_at, departed_at, arrival_source)
                     values (%s,2,'delivery',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""", lid, f"DEMO Warehouse {d[0]}", d[0], d[1], d[2], d[3], de, de + timedelta(hours=3),
                  arr_d, arr_d + timedelta(hours=2) if arr_d and st == "completed" else None, "gps" if arr_d else None)
                if rnd.random() < 0.12:
                    x("insert into load_expenses (load_id, kind, amount_cents, paid_by, billable, reimburse) values (%s,'lumper',%s,'driver',true,true)", lid, rnd.choice([7500, 12500, 15000]))
                # fuel fills along the way
                gal_total = miles / tr["mpg"]
                fills = max(1, round(gal_total / 120))
                for k in range(fills):
                    f_city = rnd.choice([o, d])
                    gal = round(gal_total / fills * rnd.uniform(0.85, 1.1), 1)
                    if rnd.random() < 0.01:
                        gal = tr["tank"] * 1.3   # anomaly: over-tank
                    ts = pu + timedelta(hours=8 * (k + 1))
                    if ts.date() > today:
                        continue
                    price = rnd.uniform(3.55, 4.15)
                    x("""insert into fuel_tx (provider, card_last4, ts, merchant, city, state, lat, lon, product, gallons, unit_price_cents, amount_cents, truck_id, person_id)
                         values ('TCS', %s, %s, %s, %s, %s, %s, %s, 'diesel', %s, %s, %s, %s, %s)""",
                      f"{1000 + trucks.index(tr):04d}", ts, rnd.choice(["DEMO Pilot", "DEMO Love's", "DEMO TA"]), f_city[0], f_city[1],
                      f_city[2] + rnd.uniform(-0.05, 0.05), f_city[3] + rnd.uniform(-0.05, 0.05), gal, round(price * 100), round(gal * price * 100), tr["id"], tr["driver"])
                tr["pos"] = d
                day = de.date() + timedelta(days=rnd.choice([0, 1, 1, 2]))
            # ELD miles per month by state (from completed loads)
        x("""insert into eld_miles (truck_id, period_start, period_end, state, miles)
             select truck_id, date_trunc('month', pu_date)::date, (date_trunc('month', pu_date) + interval '1 month - 1 day')::date, origin_state,
                    sum(loaded_miles) * 1.12
               from loads where truck_id is not null group by 1, 2, 3, 4""")

        # ── bank activity: insurance, payments, repairs, tolls, office, deposits ──
        def bank(dte, desc, cents, cat):
            x("""insert into bank_tx (batch_id, account_id, posted_date, description, amount_cents, category_id, entity_id, categorized_by, seq)
                 values (%s,%s,%s,%s,%s,%s,%s,'rule', (select count(*) + 1 from bank_tx where account_id = %s and posted_date = %s and amount_cents = %s and description = %s))""",
              batch, acct, dte, desc, cents, cats.get(cat), e1, acct, dte, cents, desc)
        m = start.replace(day=1)
        while m <= today:
            for tr in trucks:
                if not tr["owner"]:
                    bank(m + timedelta(days=4), f"DEMO TRUCK FINANCE #{tr['id']}", -rnd.choice([280000, 310000]), "Truck Payment")
            bank(m + timedelta(days=2), "DEMO FLEET INSURANCE", -rnd.choice([1850000, 1920000]), "Truck Insurance")
            bank(m + timedelta(days=9), "DEMO OFFICE RENT", -350000, "Office & Software")
            bank(m + timedelta(days=11), "DEMO ELD SUBSCRIPTION", -6000 * len(trucks), "ELD & Technology")
            for _ in range(max(1, len(trucks) // 4)):
                bank(m + timedelta(days=rnd.randint(1, 27)), "DEMO TRUCK REPAIR SHOP", -rnd.randint(30000, 450000), "Repairs & Maintenance")
            for _ in range(len(trucks)):
                bank(m + timedelta(days=rnd.randint(1, 27)), "DEMO PREPASS TOLLS", -rnd.randint(2000, 9000), "Tolls")
            m = (m + timedelta(days=32)).replace(day=1)
        x("delete from bank_tx where posted_date > %s", today)
        x("update bank_tx t set truck_id = null where truck_id is not null")

        # ── invoices + payments for delivered broker loads ──
        inv_no = 1000
        for cid in cust:
            loads = c.execute("""select id, entity_id, revenue_cents, del_date, coalesce(load_number, trip_id) ref from loads
                                  where customer_id = %s and dispatch_status = 'completed' and del_date < %s order by del_date""",
                              (cid, today - timedelta(days=2))).fetchall()
            for l in loads:
                inv_no += 1
                issued = l["del_date"] + timedelta(days=1)
                iv = one("""insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date, status, sent_at)
                            values (%s,%s,%s,%s,%s + (select payment_terms_days from customers where id = %s),'sent',%s) returning id""",
                         l["entity_id"], cid, f"INV-{inv_no:05d}", issued, issued, cid, datetime.combine(issued, time(9), CT))["id"]
                x("insert into invoice_lines (invoice_id, load_id, description, amount_cents) values (%s,%s,%s,%s)", iv, l["id"], f"Load {l['ref']}", l["revenue_cents"])
                age = (today - issued).days
                if age > 20 and rnd.random() < 0.85:
                    pay = one("insert into customer_payments (customer_id, received_on, amount_cents, method, reference) values (%s,%s,%s,'ACH',%s) returning id",
                              cid, issued + timedelta(days=rnd.randint(12, 40)), l["revenue_cents"], f"DEMO-ACH-{rnd.randrange(10**6)}")["id"]
                    x("insert into payment_allocations (payment_id, invoice_id, amount_cents) values (%s,%s,%s)", pay, iv, l["revenue_cents"])

        # ── GPS: last known positions (DEMO only — clearly labeled in the app) ──
        for tr in trucks:
            p = tr["pos"]
            c.execute("select app.ingest_gps(%s::text, %s::timestamptz, %s::numeric, %s::numeric, %s::numeric, %s::numeric, null::numeric, 'other'::text)",
                      (f"GPS-{101 + trucks.index(tr)}", datetime.now(timezone.utc) - timedelta(minutes=rnd.randint(1, 40)),
                       p[2] + rnd.uniform(-0.3, 0.3), p[3] + rnd.uniform(-0.3, 0.3), rnd.choice([0, 0, 58, 62, 65]), rnd.randint(0, 359)))
        # ── maintenance schedules (DEMO) ──
        x("insert into shops (name, city, state) values ('DEMO Truck Care', 'Joliet', 'IL')")
        for tr in trucks:
            odo = 400000 + tr["id"] * 1371
            x("update trucks set odometer = %s, odometer_at = %s where id = %s", odo, today, tr["id"])
            x("""insert into maintenance_plans (truck_id, kind, title, every_miles, every_days, last_done_on, last_done_miles)
                 values (%s, 'oil', 'Oil change', 25000, 120, %s, %s)""", tr["id"], today - timedelta(days=rnd.randint(10, 130)), odo - rnd.randint(2000, 26000))
            x("""insert into maintenance_plans (truck_id, kind, title, every_days, last_done_on)
                 values (%s, 'dot_inspection', 'DOT annual inspection', 365, %s)""", tr["id"], today - timedelta(days=rnd.randint(150, 375)))
        c.execute("insert into settings (key, value) values ('demo', 'true') on conflict do nothing")
        c.commit()
        print(json.dumps({"user_id": uid, "trucks": len(trucks), "loads": n_load}))


if __name__ == "__main__":
    main()
