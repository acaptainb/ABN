"""Scheduled reports: the worker writes them on time, keeps them, and notifies the people allowed to read them.

  ops_daily    every morning   loads today, late, missing PODs, trucks without a load (no money in it: dispatchers read it)
  week_money   every Monday    last week's revenue, driver pay, fuel; unpaid invoices; trucks from best to worst
  month_close  from the 1st    what still has to be done before closing last month
  ifta         new quarter     miles and gallons by state for each USDOT number, and what's missing

Plain SQL and arithmetic, no AI. A computer that was asleep catches up later the same day, week, month or quarter.
A company with no trucks and loads yet gets no reports.

  python -m ingest report --id N --out FILE     a saved report as PDF, with the permissions of the person asking
"""
from __future__ import annotations

import io
import json
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

KINDS = ("ops_daily", "week_money", "month_close", "ifta")


def money(cents) -> str:
    """Whole dollars: these are for reading, the pages linked next to them have the exact cents."""
    d = int((Decimal(cents or 0) / 100).quantize(Decimal(1), ROUND_HALF_UP))
    return f"-${-d:,}" if d < 0 else f"${d:,}"


def num(x) -> str:
    return f"{Decimal(x or 0).quantize(Decimal(1), ROUND_HALF_UP):,}"


def n_of(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else many or one + 's'}"


def change(now, before) -> str:
    if not before:
        return "—"
    pct = (Decimal(now or 0) - Decimal(before)) / abs(Decimal(before)) * 100
    return f"{pct:+.0f}%"


# ───────────── when ─────────────
def quarter_start(d: date) -> date:
    return date(d.year, (d.month - 1) // 3 * 3 + 1, 1)


def periods(now: datetime, hour: int = 7) -> dict[str, tuple[date, date]]:
    """Reports whose time has come, with the days they cover. `now` is the company's local time."""
    if now.hour < hour:
        return {}
    today = now.date()
    monday, first, quarter = today - timedelta(days=today.weekday()), today.replace(day=1), quarter_start(today)
    last = lambda start: start - timedelta(days=1)  # noqa: E731
    return {"ops_daily": (today, today), "week_money": (monday - timedelta(days=7), last(monday)),
            "month_close": (last(first).replace(day=1), last(first)), "ifta": (quarter_start(last(quarter)), last(quarter))}


def ifta_due(quarter_end: date) -> date:
    """The last day of the month after the quarter; the next business day when that is a weekend."""
    d = (quarter_end + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    return d + timedelta(days={5: 2, 6: 1}.get(d.weekday(), 0))


# ───────────── the reports: each returns (title, one-line summary, sections) or None when there's nothing to say ─────────────
def section(title: str, rows: list[list], head: list[str] | None = None, links: list[str | None] | None = None, note: str | None = None, most: int = 60) -> dict:
    if len(rows) > most:
        rows, links, note = rows[:most], links and links[:most], " ".join(x for x in (f"And {len(rows) - most} more.", note) if x)
    return {"title": title, "head": head, "rows": [[str(c) for c in r] for r in rows], "links": links, "note": note}


ACTIVE = "('assigned','dispatched','at_pickup','picked_up','in_transit','at_delivery')"
PLACES = "concat_ws(' → ', nullif(concat_ws(', ', l.origin_city, l.origin_state), ''), nullif(concat_ws(', ', l.dest_city, l.dest_state), '')) lane"


def ops_daily(conn, start: date, end: date):
    tz = local_tz(conn).key
    today = conn.execute(f"""
        select distinct on (l.id) l.id, coalesce(l.load_number, l.trip_id) ref, t.unit_no, p.full_name driver, {PLACES}, l.dispatch_status,
               s.kind, to_char(s.appt_start at time zone %(tz)s, 'HH12:MI AM') at, s.risk, s.late_min
          from loads l join load_stops s on s.load_id = l.id left join trucks t on t.id = l.truck_id left join people p on p.id = l.person_id
         where l.dispatch_status not in ('cancelled') and s.kind in ('pickup','delivery') and (s.appt_start at time zone %(tz)s)::date = %(day)s
         order by l.id, s.departed_at is not null, s.seq""", {"tz": tz, "day": start}).fetchall()
    late = conn.execute(f"""
        select distinct on (l.id) l.id, coalesce(l.load_number, l.trip_id) ref, t.unit_no, s.kind, s.city, s.state, s.late_min,
               to_char(s.eta at time zone %s, 'Mon DD HH12:MI AM') eta
          from loads l join load_stops s on s.load_id = l.id left join trucks t on t.id = l.truck_id
         where l.dispatch_status in {ACTIVE} and s.departed_at is null and s.arrived_at is null
           and (s.risk = 'late' or coalesce(s.appt_end, s.appt_start) < now()) order by l.id, s.seq""", (tz,)).fetchall()
    open_ = conn.execute(f"""select l.id, coalesce(l.load_number, l.trip_id) ref, {PLACES}, l.pu_date from loads l
                              where l.dispatch_status in ('new','available') and l.truck_id is null and l.pu_date <= %s order by l.pu_date limit 20""",
                         (start + timedelta(days=2),)).fetchall()
    pods = conn.execute("""select l.id, coalesce(l.load_number, l.trip_id) ref, t.unit_no, (now()::date - l.delivered_at::date) days from loads l left join trucks t on t.id = l.truck_id
                            where l.source = 'dispatch' and l.dispatch_status in ('delivered','completed') and l.delivered_at between now() - interval '30 days' and now() - interval '24 hours'
                              and not exists (select 1 from documents d where d.load_id = l.id and d.doc_type in ('pod','bol') and not d.archived)
                            order by l.delivered_at""").fetchall()
    idle = conn.execute(f"""select t.id, t.unit_no, (select max(del_date) from loads l where l.truck_id = t.id and l.dispatch_status in ('delivered','completed')) last,
                                  exists (select 1 from service_records r where r.truck_id = t.id and r.closed_on is null and r.out_of_service) shop
                             from trucks t where t.active and not exists (select 1 from loads l where l.truck_id = t.id and l.dispatch_status in {ACTIVE})
                            order by last nulls first""").fetchall()
    due = conn.execute("select truck_id, unit_no, title, status from maintenance_due where status in ('overdue','due_soon') order by status, unit_no limit 20").fetchall()
    off = conn.execute("""select p.full_name, app.day_range(o.from_on, o.to_on) days, o.status from driver_time_off o join people p on p.id = o.person_id
                           where o.status in ('approved','requested') and o.from_on <= %s and o.to_on >= %s order by o.status, o.from_on""", (start + timedelta(days=2), start)).fetchall()
    safety = conn.execute("""select label, what, overdue, to_char(due_at at time zone %s, 'Mon DD') due, accident_id, inspection_id from safety_todo
                              where due_at < now() + interval '3 days' order by due_at limit 20""", (tz,)).fetchall()
    load_links = lambda rows: [f"/dispatch/loads/{r['id']}" for r in rows]  # noqa: E731
    out = [section("Appointments today", [[r["ref"], r["unit_no"] or "no truck", r["driver"] or "—", r["kind"], r["at"] or "—", r["lane"]] for r in today],
                   ["Load", "Truck", "Driver", "Next", "Time", "Lane"], load_links(today)),
           section("Late or about to be", [[r["ref"], r["unit_no"] or "no truck", f"{r['kind']} {r['city'] or ''}, {r['state'] or ''}", r["eta"] or "no ETA"] for r in late],
                   ["Load", "Truck", "Stop", "ETA"], load_links(late)),
           section("Loads without a truck (next 2 days)", [[r["ref"], r["lane"], r["pu_date"]] for r in open_], ["Load", "Lane", "Pickup"], load_links(open_)),
           section("Delivered, no POD yet", [[r["ref"], r["unit_no"] or "—", n_of(r["days"], "day")] for r in pods], ["Load", "Truck", "Since"], load_links(pods), most=15),
           section("Trucks without a load", [[r["unit_no"], "in the shop" if r["shop"] else "free", r["last"] or "never"] for r in idle],
                   ["Truck", "Now", "Last delivery"], [f"/trucks/{r['id']}" for r in idle]),
           section("Maintenance", [[r["unit_no"], r["title"], r["status"].replace("_", " ")] for r in due], ["Truck", "Service", "Status"],
                   [f"/maintenance?truck={r['truck_id']}" for r in due]),
           section("Drivers off (next 2 days)", [[r["full_name"], r["days"], "approved" if r["status"] == "approved" else "waiting for an answer"] for r in off], ["Driver", "Days", ""], ["/time-off"] * len(off)),
           section("Safety", [[r["label"], r["what"], f"was due {r['due']}" if r["overdue"] else r["due"]] for r in safety], ["About", "To do", "By"],
                   [f"/safety/accidents/{r['accident_id']}" if r["accident_id"] else f"/safety/inspections/{r['inspection_id']}" for r in safety])]
    free = sum(not r["shop"] for r in idle)
    summary = " · ".join([n_of(len(today), "load") + " with an appointment", f"{len(late)} late", f"{len(pods)} missing POD", n_of(free, "truck") + " without a load"])
    return f"Today's operations, {start:%a %b %d}", summary, out


def week_money(conn, start: date, end: date):
    def totals(a: date, b: date) -> dict:
        r = conn.execute("""select count(*) loads, coalesce(sum(revenue_cents), 0) gross, coalesce(sum(loaded_miles), 0) miles, coalesce(sum(pay_cents), 0) pay,
                                   coalesce(sum(expense_cents), 0) exp from load_profit where pu_date between %s and %s""", (a, b)).fetchone()
        fuel = conn.execute("""select coalesce(sum(f.amount_cents) filter (where t.ownership is distinct from 'owner_op'), 0) fuel,
                                      coalesce(sum(f.amount_cents) filter (where t.ownership = 'owner_op'), 0) owner_fuel
                                 from fuel_tx f left join trucks t on t.id = f.truck_id left join import_batches b on b.id = f.batch_id
                                where b.voided_at is null and (f.ts at time zone 'America/Chicago')::date between %s and %s""", (a, b)).fetchone()
        return {**r, **fuel, "left": r["gross"] - r["pay"] - r["exp"] - fuel["fuel"]}
    now, before = totals(start, end), totals(start - timedelta(days=7), start - timedelta(days=1))
    per_mile = lambda t: f"${Decimal(t['gross']) / Decimal(t['miles']) / 100:.2f}" if t["miles"] else "—"  # noqa: E731
    rows = [[label, show(now[k]), show(before[k]), change(now[k], before[k])] for label, k, show in
            (("Loads", "loads", num), ("Revenue", "gross", money), ("Loaded miles", "miles", num), ("Driver and owner pay", "pay", money),
             ("Load expenses", "exp", money), ("Fuel", "fuel", money), ("Left after these", "left", money), ("Fuel advanced to owner-operators", "owner_fuel", money))]
    rows.insert(3, ["Revenue per loaded mile", per_mile(now), per_mile(before), ""])
    trucks = conn.execute("""with l as (select truck_id, count(*) n, sum(revenue_cents) gross, sum(pay_cents + expense_cents) cost from load_profit
                                          where pu_date between %(a)s and %(b)s and truck_id is not null group by 1),
                                  f as (select f.truck_id, sum(f.amount_cents) fuel from fuel_tx f left join import_batches b on b.id = f.batch_id
                                         where b.voided_at is null and (f.ts at time zone 'America/Chicago')::date between %(a)s and %(b)s group by 1)
                             select t.id, t.unit_no, coalesce(l.n, 0) n, coalesce(l.gross, 0) gross, coalesce(f.fuel, 0) fuel, t.ownership = 'owner_op' owner,
                                    coalesce(l.gross, 0) - coalesce(l.cost, 0) - case when t.ownership = 'owner_op' then 0 else coalesce(f.fuel, 0) end rest
                               from trucks t left join l on l.truck_id = t.id left join f on f.truck_id = t.id
                              where l.truck_id is not null or f.truck_id is not null order by rest desc""", {"a": start, "b": end}).fetchall()
    owed = conn.execute("""select coalesce(sum(balance_cents), 0) total, coalesce(sum(balance_cents) filter (where days_overdue > 0), 0) late,
                                  count(*) filter (where days_overdue > 0) n from invoice_balances where status not in ('void','draft') and balance_cents > 0""").fetchone()
    late = conn.execute("""select b.invoice_id, b.invoice_number, c.name, b.days_overdue, b.balance_cents from invoice_balances b join customers c on c.id = b.customer_id
                            where b.status not in ('void','draft') and b.balance_cents > 0 and b.days_overdue > 0 order by b.days_overdue desc limit 10""").fetchall()
    waiting = conn.execute("""select count(*) n, coalesce(sum(l.revenue_cents), 0) c from valid_loads l where l.source = 'dispatch' and l.dispatch_status in ('delivered','completed')
                               and not exists (select 1 from invoice_lines x join invoices i on i.id = x.invoice_id where x.load_id = l.id and i.status <> 'void')""").fetchone()
    factor = conn.execute("select name, reserve_cents, fees_this_year_cents fees, open_invoices n from factoring_balances where active or open_invoices > 0 order by name").fetchall()
    out = [section("The week", rows, ["", "Last week", "Week before", "Change"],
                   note="Loads count in the week they were picked up. Truck payments, insurance and repairs are monthly and are not in this table. "
                        "Owner-operators' fuel comes back out of their settlement, so it is not a cost here."),
           section("Trucks, best to worst", [[t["unit_no"] + (" (owner-op)" if t["owner"] else ""), t["n"], money(t["gross"]), money(t["fuel"]), money(t["rest"])] for t in trucks],
                   ["Truck", "Loads", "Revenue", "Fuel", "Left"], [f"/trucks/{t['id']}" for t in trucks]),
           section("Money owed to you", [["All unpaid invoices", money(owed["total"])], [f"Overdue ({n_of(owed['n'], 'invoice')})", money(owed["late"])],
                                         [f"Delivered, not invoiced ({n_of(waiting['n'], 'load')})", money(waiting["c"])]], links=["/finance/invoices"] * 3),
           *([section("Factoring", [[x["name"], x["n"], money(x["reserve_cents"]), money(x["fees"])] for x in factor],
                      ["Company", "Invoices not paid by the broker yet", "Reserve coming to you", "Fees this year"],
                      note="Unpaid invoices above include the ones you sold, until the broker pays the factoring company.")] if factor else []),
           section("Longest overdue", [[r["invoice_number"], r["name"], n_of(r["days_overdue"], "day"), money(r["balance_cents"])] for r in late],
                   ["Invoice", "Customer", "Overdue", "Amount"], [f"/finance/invoices/{r['invoice_id']}" for r in late])]
    if not (now["loads"] or now["fuel"] or now["owner_fuel"] or before["loads"] or owed["total"]):
        return None
    return (f"Week of {start:%b %d} to {end:%b %d}", f"{money(now['gross'])} on {n_of(now['loads'], 'load')}, {money(now['left'])} left after pay and fuel · {money(owed['late'])} overdue", out)


def month_close(conn, start: date, end: date):
    one = lambda sql, *a: next(iter(conn.execute(sql, a).fetchone().values()))  # noqa: E731
    if not (one("select count(*) from valid_loads where pu_date between %s and %s", start, end) or one("select count(*) from bank_tx where posted_date between %s and %s", start, end)):
        return None
    month = f"{start:%Y-%m}"
    checks = [
        ("Bank lines without a category", one("select count(*) from q_uncategorized_bank where posted_date between %s and %s", start, end), "/expenses"),
        ("Fuel not linked to a truck", one("select count(*) from q_unassigned_fuel where (ts at time zone 'America/Chicago')::date between %s and %s", start, end), "/fuel"),
        ("Loads without a truck", one("select count(*) from valid_loads where truck_id is null and pu_date between %s and %s", start, end), "/dispatch/loads"),
        ("Loads where nobody gets driver pay", one("""select count(*) from valid_loads l where l.truck_id is not null and l.pu_date between %s and %s and l.revenue_cents > 0
                                                       and not exists (select 1 from load_payees p where p.load_id = l.id)""", start, end), "/dispatch/loads"),
        ("Delivered loads not invoiced", one("""select count(*) from valid_loads l where l.source = 'dispatch' and l.dispatch_status in ('delivered','completed') and l.pu_date between %s and %s
                                                and not exists (select 1 from invoice_lines x join invoices i on i.id = x.invoice_id where x.load_id = l.id and i.status <> 'void')""", start, end), "/finance/invoices"),
        ("Settlements still draft or in review", one("select count(*) from settlements where status in ('draft','reviewed') and period_end between %s and %s", start, end), "/settlements"),
        ("Open alerts from the month", one("select count(*) from alerts where status = 'open' and coalesce(period_start, created_at::date) between %s and %s", start, end), "/alerts"),
    ]
    stale = conn.execute("""select a.nickname, max(t.posted_date) last from bank_accounts a left join bank_tx t on t.account_id = a.id and t.posted_date <= %s
                             where a.active group by a.id, a.nickname having max(t.posted_date) is null or max(t.posted_date) < %s order by 1""", (end, end - timedelta(days=5))).fetchall()
    missing = [[r["nickname"], f"nothing after {r['last']}" if r["last"] else "nothing imported yet"] for r in stale]
    if not one("select count(*) from eld_miles where period_end >= %s and period_start <= %s", start, end):
        missing.append(["ELD miles", "nothing for this month"])
    if not one("select count(*) from fuel_tx where (ts at time zone 'America/Chicago')::date between %s and %s", start, end):
        missing.append(["Fuel cards", "nothing for this month"])
    todo = [c for c in checks if c[1]]
    locked = one("select count(*) from month_locks where month = %s", start)
    out = [section("Still to do", [[c[0], c[1]] for c in todo], ["", "How many"], [c[2] for c in todo], None if todo else "Nothing left here."),
           section("Statements and files missing", missing, ["Source", ""], ["/imports"] * len(missing), None if missing else "Everything is in."),
           section("Month lock", [[month, "locked" if locked else "open: lock it when the list above is empty"]])]
    n = len(todo) + len(missing)
    return f"Closing {start:%B %Y}", f"{n_of(n, 'thing')} left to do" if n else "Ready to lock", out


def ifta(conn, start: date, end: date):
    if date.today() > ifta_due(end):        # a new installation in the middle of a quarter: that return is long filed
        return None
    rows = conn.execute("select * from ifta_by_entity where quarter = %s order by entity nulls last, state", (start,)).fetchall()
    if not rows:
        return None
    due, out = ifta_due(end), []
    for who in dict.fromkeys((r["entity"], r["usdot"]) for r in rows):
        mine = [r for r in rows if (r["entity"], r["usdot"]) == who]
        miles, gallons, gps = (sum(r[k] for r in mine) for k in ("miles", "gallons", "gps_miles"))
        name = f"{who[0]}" + (f" (USDOT {who[1]})" if who[1] else "") if who[0] else "Not linked to a truck"
        out.append(section(name, [["Outside US" if r["state"] == "ZZ" else r["state"], num(r["miles"]), f"{r['gallons']:,.1f}"] for r in mine] + [["Total", num(miles), f"{gallons:,.1f}"]], ["State", "Miles", "Gallons"],
                           note=f"{miles / gallons:.2f} miles per gallon. Normal is about 5 to 9; outside that, miles or fuel are missing." if gallons and miles else "Miles or gallons are missing completely."))
        if gps:
            out[-1]["note"] += f" {num(gps)} of these miles come from GPS, for days without an ELD report. Use the ELD report for filing when you can."
    gaps = conn.execute("""select truck_id, unit_no, sum(miles) miles, sum(gallons) gallons from ifta_by_truck where quarter = %s and truck_id is not null
                            group by 1, 2 having sum(miles) = 0 or sum(gallons) = 0 order by 2""", (start,)).fetchall()
    out.append(section("Trucks with only half the data", [[g["unit_no"], "fuel but no miles" if not g["miles"] else "miles but no fuel"] for g in gaps], ["Truck", ""],
                       [f"/trucks/{g['truck_id']}" for g in gaps], None if gaps else "None."))
    q = (start.month - 1) // 3 + 1
    return f"IFTA Q{q} {start.year}", f"Return due {due:%b %d, %Y} · " + (f"{n_of(len(gaps), 'truck')} with missing data" if gaps else "every truck has miles and fuel"), out


MAKE = {"ops_daily": ops_daily, "week_money": week_money, "month_close": month_close, "ifta": ifta}


# ───────────── running ─────────────
def local_tz(conn) -> ZoneInfo:
    r = conn.execute("select value #>> '{}' v from settings where key = 'timezone'").fetchone()
    try:
        return ZoneInfo((r and r["v"]) or "America/Chicago")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("America/Chicago")


def run(conn, now: datetime | None = None) -> dict:
    """Write every report that is due and not written yet (worker, per company, as its owner)."""
    if not conn.execute("select exists (select 1 from trucks) and exists (select 1 from loads) ok").fetchone()["ok"]:
        return {}
    s = {r["key"]: r["value"] for r in conn.execute("select key, value from settings where key = 'reports_hour' or key like 'report_off:%%'")}
    hour = s.get("reports_hour", 7)
    now = now.astimezone(local_tz(conn)) if now else datetime.now(local_tz(conn))
    made, failed = [], []
    for kind, (start, end) in periods(now, int(hour) if str(hour).isdigit() else 7).items():
        if s.get(f"report_off:{kind}") is True or conn.execute("select 1 from scheduled_reports where kind = %s and period_start = %s", (kind, start)).fetchone():
            continue
        try:
            with conn.transaction():
                made_one = MAKE[kind](conn, start, end)
                if made_one:
                    title, summary, sections = made_one
                    conn.execute("select app.save_report(%s, %s, %s, %s, %s, %s)", (kind, start, end, title, summary, json.dumps({"sections": sections})))
                    made.append(kind)
        except Exception as e:  # noqa: BLE001 — one broken report must not hold back the others
            failed.append(f"{kind}: {type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}")
    conn.commit()
    if failed:
        raise RuntimeError("; ".join(failed))
    return {"reports": len(made)} if made else {}


def pdf(r: dict) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    base = ParagraphStyle("b", fontName="Helvetica", fontSize=9, leading=12)
    bold = ParagraphStyle("t", parent=base, fontName="Helvetica-Bold")
    h1, h2 = ParagraphStyle("h1", parent=bold, fontSize=16, leading=21), ParagraphStyle("h2", parent=bold, fontSize=11, leading=15)
    grey = ParagraphStyle("g", parent=base, textColor=colors.HexColor("#666666"))
    p = lambda t, style=base: Paragraph(escape(str(t)).replace("→", "to"), style)  # noqa: E731 — the built-in font has no arrow
    story = [p(r["title"], h1), p(r["summary"], grey), Spacer(1, 10)]
    for s in r["content"]["sections"]:
        story += [Spacer(1, 8), p(s["title"], h2)]
        if s["rows"]:
            rows = ([[p(c, bold) for c in s["head"]]] if s.get("head") else []) + [[p(c) for c in row] for row in s["rows"]]
            width = 512 / len(rows[0])
            story.append(Table(rows, colWidths=[width] * len(rows[0]), repeatRows=1 if s.get("head") else 0, hAlign="LEFT", style=TableStyle([
                ("LINEBELOW", (0, 0), (-1, -1), 0.4, colors.lightgrey), ("LEFTPADDING", (0, 0), (0, -1), 0), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)])))
        if s.get("note") or not s["rows"]:
            story.append(p(s.get("note") or "None.", grey))
    out = io.BytesIO()
    SimpleDocTemplate(out, pagesize=letter, leftMargin=50, rightMargin=50, topMargin=45, bottomMargin=45, title=r["title"]).build(story)
    return out.getvalue()


def to_file(conn, report_id: int, out: str) -> dict:
    r = conn.execute("select title, summary, content from scheduled_reports where id = %s", (report_id,)).fetchone()     # only reports this person may read
    if not r:
        return {"error": "Report not found"}
    Path(out).write_bytes(pdf(r))
    return {"title": r["title"]}
