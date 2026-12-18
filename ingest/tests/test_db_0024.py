"""Migration 0024 behaviour, against a real (scratch) database. Everything is rolled back.

Skipped unless ABN_TEST_DB is a superuser URL of a scratch copy that has been migrated, e.g.
  ABN_TEST_DB=postgresql:///abn_tracka_test  python -m pytest ingest/tests/test_db_0024.py
"""
import os
from datetime import date

import pytest

URL = os.environ.get("ABN_TEST_DB")
pytestmark = pytest.mark.skipif(not URL, reason="ABN_TEST_DB is not set")

D = date(2031, 3, 10)      # far from any demo data


@pytest.fixture
def db():
    import psycopg
    from psycopg.rows import dict_row
    if "test" not in URL:
        raise SystemExit("ABN_TEST_DB must name a scratch database with 'test' in its name")
    with psycopg.connect(URL, row_factory=dict_row) as c:
        yield Fleet(c)
        c.rollback()


class Fleet:
    """A tiny company: one LLC, two trucks, a regular driver on each. Runs as the app role, as the owner user."""

    def __init__(self, c):
        self.c = c
        self.owner = self.v("select user_id from app.automation_users() limit 1")
        c.execute("select set_config('app.user_id', %s, true)", (str(self.owner),))
        c.execute("set local role abn_app")
        self.ent = self.v("insert into entities (name, short_name, usdot) values ('T24 LLC', 'T24', '24') returning id")
        self.tier = self.v("select id from pay_tiers where code = 'solo_std'")
        self.owner_tier = self.v("select id from pay_tiers where code = 'owner_std'")
        self.t1, self.t2 = self.truck("T24-1"), self.truck("T24-2")
        self.anna, self.bob = self.person("T24 Anna"), self.person("T24 Bob")
        self.assign(self.t1, self.anna)
        self.assign(self.t2, self.bob)

    def without_chat(self):
        """The scratch copy may hold Telegram messages from trying things out: gone for this test."""
        self.c.execute("reset role")
        for t in ("telegram_facts", "document_chunks", "telegram_messages", "telegram_senders", "telegram_words", "telegram_chats", "ai_jobs"):
            self.c.execute(f"delete from {t}")
        self.c.execute("set local role abn_app")

    def q(self, sql, *a):
        return self.c.execute(sql, a).fetchall()

    def v(self, sql, *a):
        return next(iter(self.c.execute(sql, a).fetchone().values()))

    def truck(self, unit, ownership="company"):
        return self.v("insert into trucks (unit_no, entity_id, ownership, tank_capacity_gal, in_service_date) values (%s,%s,%s,200,'2030-01-01') returning id",
                      unit, self.ent, ownership)

    def person(self, name, role="driver"):
        return self.v("insert into people (full_name, role, entity_id, hire_date) values (%s,%s,%s,'2030-01-01') returning id", name, role, self.ent)

    def assign(self, truck, person, tier=None, seat="solo"):
        self.c.execute("insert into truck_assignments (truck_id, person_id, seat, pay_tier_id, start_date) values (%s,%s,%s,%s,'2030-01-01')",
                       (truck, person, seat, tier or self.tier))

    def load(self, truck, person, cents, pu=D, de=D, status="completed", **cols):
        cols = {"source": "dispatch", "trip_id": f"T24-{cents}-{pu}", "entity_id": self.ent, "truck_id": truck, "person_id": person, "pu_date": pu,
                "del_date": de, "revenue_cents": cents, "status": "completed", "dispatch_status": status, **cols}
        return self.v(f"insert into loads ({','.join(cols)}) values ({','.join(['%s'] * len(cols))}) returning id", *cols.values())

    def bank(self, cents, cat=None, **cols):
        acct = self.v("insert into bank_accounts (institution, nickname, last4, kind) values ('T24','T24',%s,'checking') on conflict (org_id, institution, last4) do update set nickname = 'T24' returning id", "2424")
        cols = {"account_id": acct, "posted_date": D, "description": f"T24 {cents}", "amount_cents": cents, "entity_id": self.ent,
                "category_id": self.v("select id from categories where name = %s", cat) if cat else None, **cols}
        return self.v(f"insert into bank_tx ({','.join(cols)}) values ({','.join(['%s'] * len(cols))}) returning id", *cols.values())

    def fails(self, sql, *a):
        import psycopg
        try:
            with self.c.transaction():
                self.c.execute(sql, a)
                self.c.execute("set constraints all immediate")
        except psycopg.Error as e:
            return str(e)
        finally:
            self.c.execute("set constraints all deferred")
        return None


def test_fill_in_driver_is_paid_instead_of_the_regular(db):
    normal, filled = db.load(db.t1, db.anna, 100_000), db.load(db.t1, db.bob, 200_000)
    pay = {r["load_id"]: r for r in db.q("select * from load_pay where load_id = any(%s)", [normal, filled])}
    assert pay[normal]["driver_pay_cents"] == 30_000 and not pay[normal]["has_fill_in"]
    assert pay[filled]["driver_pay_cents"] == 60_000 and pay[filled]["has_fill_in"]      # once, not twice
    assert [r["person_id"] for r in db.q("select person_id from load_payees where load_id = %s", filled)] == [db.bob]


def test_fill_in_with_no_pay_terms_is_reported_not_guessed(db):
    new = db.person("T24 New")
    lid = db.load(db.t1, new, 100_000)
    r = db.q("select driver_pay_cents, people_on_truck from load_pay where load_id = %s", lid)[0]
    assert r["driver_pay_cents"] == 0 and r["people_on_truck"] == 0


def test_owner_operator_stays_paid_when_someone_else_drives(db):
    t3, carl = db.truck("T24-3", "owner_op"), db.person("T24 Carl", "owner")
    db.assign(t3, carl, db.owner_tier)
    r = db.q("select owner_pay_cents, driver_pay_cents from load_pay where load_id = %s", db.load(t3, db.bob, 100_000))[0]
    assert r == {"owner_pay_cents": 88_000, "driver_pay_cents": 30_000}


def test_fuel_gallons_split(db):
    ins = "insert into fuel_tx (provider, card_last4, ts, product, gallons, amount_cents, truck_id, state{}) values ('TCS','2424',%s,%s,100,40000,%s,'IL'{}) returning id"
    db.c.execute(ins.format("", ""), ("2031-03-10 12:00Z", "diesel", db.t1))
    db.c.execute(ins.format("", ""), ("2031-03-11 12:00Z", "reefer", db.t1))
    db.c.execute(ins.format(", tractor_gal, reefer_gal", ", 70, 30"), ("2031-03-12 12:00Z", "diesel", db.t1))
    assert db.v("select diesel_gallons from truck_month_pnl where truck_id = %s", db.t1) == 170
    assert db.v("select fuel_cents from truck_month_pnl where truck_id = %s", db.t1) == 120_000
    row = db.q("select gallons, usdot from ifta_by_entity where entity_id = %s", db.ent)
    assert row == [{"gallons": 170, "usdot": "24"}]
    assert "fuel_tx_split_total" in db.fails(ins.format(", tractor_gal", ", 60"), "2031-03-13 12:00Z", "diesel", db.t1)


def test_bank_splits_drive_the_pnl(db):
    tx = db.bank(-100_000, "Truck Insurance", truck_id=db.t1)
    cat = lambda n: db.v("select id from categories where name = %s", n)  # noqa: E731
    ins = "insert into bank_tx_splits (bank_tx_id, amount_cents, category_id, truck_id) values (%s,%s,%s,%s)"
    assert "add up to" in db.fails(ins, tx, -60_000, cat("Truck Insurance"), db.t1)
    db.c.execute(ins, (tx, -60_000, cat("Truck Insurance"), db.t1))
    db.c.execute(ins, (tx, -30_000, cat("Repairs & Maintenance"), db.t2))
    db.c.execute(ins, (tx, -10_000, cat("Intercompany Transfer"), None))
    db.c.execute("set constraints all immediate")
    pnl = {r["truck_id"]: r for r in db.q("select * from truck_month_pnl where truck_id = any(%s)", [db.t1, db.t2])}
    assert pnl[db.t1]["company_costs_cents"] == 60_000 and pnl[db.t2]["repairs_cents"] == 30_000
    assert db.q("select 1 from month_overhead where entity_id = %s", db.ent) == []        # the transfer between LLCs is no cost


def test_month_end_bridge_adds_up(db):
    db.load(db.t1, db.anna, 100_000, date(2031, 3, 5), date(2031, 3, 6))
    db.load(db.t1, db.anna, 50_000, date(2031, 3, 31), date(2031, 4, 2))                   # on the road at month end
    db.bank(80_000, "Revenue")
    m = {r["month"]: r for r in db.q("select * from month_in_transit_bridge where entity_id = %s", db.ent)}
    mar, apr = m[date(2031, 3, 1)], m[date(2031, 4, 1)]
    assert (mar["booked_cents"], mar["in_transit_end_cents"], mar["delivered_cents"], mar["cash_cents"], mar["receivable_change_cents"]) == (150_000, 50_000, 100_000, 80_000, 20_000)
    assert (apr["booked_cents"], apr["in_transit_start_cents"], apr["delivered_cents"]) == (0, 50_000, 50_000)


def settlement(db, person, pay, lines=(), split=False, end=D):
    sid = db.v("insert into settlements (person_id, truck_id, entity_id, period_start, period_end, tier_percent, gross_cents, pay_cents, team_split) values (%s,%s,%s,%s,%s,88,%s,%s,%s) returning id",
               person, db.t1, db.ent, end, end, pay, pay, split)
    for cents, origin, rc in lines:
        db.c.execute("insert into settlement_lines (settlement_id, type, label, amount_cents, origin, recurring_cost_id, confirm_state) values (%s,'deduction','x',%s,%s,%s,'confirmed')", (sid, cents, origin, rc))
    db.c.execute("select app.recalc_settlement(%s)", (sid,))
    return sid


def approve(db, sid):
    db.c.execute("update settlements set status = 'reviewed' where id = %s", (sid,))
    db.c.execute("update settlements set status = 'approved' where id = %s", (sid,))


def balance(db, person, origin):
    return db.v("select coalesce(sum(amount_cents), 0)::bigint from person_ledger where person_id = %s and origin = %s", person, origin)


def test_negative_settlement_carries_over_and_void_reverses_it(db):
    s1 = settlement(db, db.anna, 20_000, [(50_000, None, None)])
    approve(db, s1)
    assert balance(db, db.anna, "carryover") == 30_000
    s2 = settlement(db, db.anna, 100_000, [(30_000, "carryover", None)], end=date(2031, 3, 17))
    assert db.v("select net_cents from settlements where id = %s", s2) == 70_000
    approve(db, s2)
    assert balance(db, db.anna, "carryover") == 0
    db.c.execute("update settlements set status = 'void', void_reason = 'test' where id = %s", (s2,))
    assert balance(db, db.anna, "carryover") == 30_000


def test_carryover_is_not_shared_with_the_team_partner(db):
    s = settlement(db, db.anna, 100_000, [(20_000, None, None), (10_000, "carryover", None)], split=True)
    assert db.v("select net_cents from settlements where id = %s", s) == 30_000             # (100 − 20) / 2 − 10


def test_escrow_is_held_not_income(db):
    t3, carl = db.truck("T24-3", "owner_op"), db.person("T24 Carl", "owner")
    rc = db.v("insert into recurring_costs (truck_id, person_id, type, amount_cents, frequency, charge_to, start_date, target_cap_cents) values (%s,%s,'other',25000,'per_period','owner','2031-01-01',100000) returning id", t3, carl)
    sid = settlement(db, carl, 100_000, [(25_000, None, rc)])
    approve(db, sid)
    assert balance(db, carl, "escrow") == -25_000                                            # − = the company owes them
    assert db.v("select taken_cents from recurring_cost_taken where recurring_cost_id = %s", rc) == 25_000
    assert db.q("select 1 from truck_month_pnl where truck_id = %s and recovered_cents <> 0", db.t1) == []


def test_telegram_pairing(db):
    code = db.v("select code from app.create_telegram_code(%s)", db.anna)
    redeem = "select * from app.redeem_telegram_code(%s, %s, 'anna', 'Anna')"
    assert "Only the worker" in db.fails(redeem, code, 777001)
    db.c.execute("select set_config('app.worker', '1', true)")
    assert db.q(redeem, "000000" if code != "000000" else "000001", 777001)[0]["message"] == "bad_code"
    assert db.q(redeem, code, -100777)[0]["message"] == "private_chat_only"
    r = db.q(redeem, code, 777001)[0]
    assert r["ok"] and r["person_id"] == db.anna
    assert db.q(redeem, code, 777002)[0]["message"] == "bad_code"                            # one use only
    for _ in range(5):
        db.q(redeem, "999999", 777003)
    assert db.q(redeem, "999999", 777003)[0]["message"] == "blocked"
    assert "permission denied" in db.fails("select code from telegram_pairing_codes")


def test_ai_role_only_reads_business_tables(db):
    lid = db.load(db.t1, db.anna, 100_000)
    db.c.execute("set local role abn_ai")
    assert db.v("select driver_pay_cents from load_pay where load_id = %s", lid) == 30_000
    for v in ("entity_month_pnl", "broker_scorecard", "owner_recovery", "maintenance_forecast", "load_chain", "expirations", "truck_status_now"):
        db.q(f"select * from {v} limit 1")
    for t in ("users", "mailboxes", "auth_tokens", "audit_log", "telegram_pairing_codes", "telegram_links", "login_attempts", "email_messages", "ai_messages"):
        assert "permission denied" in db.fails(f"select * from {t}"), t
    assert "permission denied" in db.fails("update loads set revenue_cents = 0")
    assert "permission denied" in db.fails("select app.mailbox_secret(1)")
    db.c.execute("select set_config('app.user_id', '0', true)")                             # nobody signed in → nothing visible
    assert db.q("select * from loads") == []


def test_seed_and_notify_are_really_locked_now(db):
    assert "permission denied" in db.fails("select app.seed_org(1)")
    assert db.v("select count(*)::int from alert_rule_settings where rule_code in ('T1','P1')") == 2
    assert db.v("select params ? 'window_before_min' from alert_rule_settings where rule_code = 'F5'")


def test_performance_cache_matches_live(db):
    live = db.q("select * from app.truck_performance(90) order by truck_id")
    db.c.execute("select app.refresh_truck_performance(90)")
    assert db.q("select * from app.truck_performance_cached(90) order by truck_id") == live


def test_f5_window_and_insights_run(db):
    from ingest.insights import collect
    from ingest.rules import f5_location
    from ingest.rules.base import RuleContext
    db.c.execute("""insert into fuel_tx (provider, card_last4, ts, product, gallons, amount_cents, truck_id, state, lat, lon) values
                    ('TCS','2424','2031-03-10 18:00Z','diesel',100,40000,%s,'IL',41.88,-87.63)""", (db.t1,))
    gps = "insert into gps_positions (source, device_id, truck_id, ts, lat, lon) values ('other','T24',%s,%s,%s,%s)"
    db.c.execute(gps, (db.t1, "2031-03-10 18:05Z", 43.5, -87.63))                  # long gone when the sale posted…
    ctx = RuleContext(db.c, date(2031, 3, 1), date(2031, 3, 31))
    assert len(f5_location.detect(f5_location.load(ctx, {}), {})) == 1
    db.c.execute(gps, (db.t1, "2031-03-10 16:30Z", 41.88, -87.63))                 # …but it was at the pump 90 minutes earlier
    assert f5_location.detect(f5_location.load(ctx, {}), {}) == []
    collect(db.c)                                                                  # every insights query runs as the app role


def test_t1_and_tolls_link_when_the_transponder_is_added(db):
    from ingest.rules import t1_tolls
    from ingest.rules.base import RuleContext
    db.load(db.t1, db.anna, 100_000)
    db.c.execute("insert into toll_tx (provider, transponder, ts, plaza, amount_cents) values ('T','998877','2031-03-10 18:00Z','P',900), ('T','998877','2031-03-20 18:00Z','P',900)")
    ctx = RuleContext(db.c, date(2031, 3, 1), date(2031, 3, 31))
    assert [a.key for a in t1_tolls.detect(t1_tolls.load(ctx, {}), {})] == ["unknown:998877:2031-03"]
    db.c.execute("update trucks set toll_transponder = '00-998877' where id = %s", (db.t1,))
    assert [a.key for a in t1_tolls.detect(t1_tolls.load(ctx, {}), {})] == [f"noload:{db.t1}:2031-03-20"]


def test_every_rule_query_runs(db):
    from ingest.rules import RUNNERS
    from ingest.rules.base import RuleContext
    ctx = RuleContext(db.c, date(2026, 11, 1), date(2026, 11, 30))
    for code, run in RUNNERS.items():
        run(ctx, db.v("select params from alert_rule_settings where rule_code = %s", code))


class NoCommit:
    """The runner commits its work; inside a test everything stays in the one transaction that is rolled back."""
    def __init__(self, c):
        self.c = c

    def execute(self, *a):
        return self.c.execute(*a)

    def commit(self):
        pass


def draft(db, ent, start, end):
    from ingest.settlements.runner import draft_run
    r = draft_run(NoCommit(db.c), ent, start, end)
    return {x["person"]: db.q("select * from settlements where id = %s", x["id"])[0] for x in r["drafts"]}, r


W1, W2 = (date(2031, 3, 3), date(2031, 3, 9)), (date(2031, 3, 10), date(2031, 3, 16))


def test_draft_pays_the_fill_in_and_not_the_regular_driver(db):
    db.load(db.t1, db.bob, 200_000)
    drafts, r = draft(db, db.ent, *W2)
    assert list(drafts) == ["T24 Bob"] and drafts["T24 Bob"]["net_cents"] == 60_000
    assert "Fill-in" in drafts["T24 Bob"]["review_notes"]
    assert draft(db, db.ent, *W2)[0] == {}                                                  # running it again adds nothing


def test_draft_holds_a_load_until_its_pod_then_pays_it_once(db):
    lid = db.load(db.t1, db.anna, 100_000, date(2031, 3, 5), date(2031, 3, 6), pod_hold_pay=True)
    drafts, r = draft(db, db.ent, *W1)
    assert drafts == {} and any("Missing POD" in s["reason"] for s in r["skipped"])
    db.c.execute("update loads set pod_verified = true where id = %s", (lid,))
    drafts, _ = draft(db, db.ent, *W2)
    assert drafts["T24 Anna"]["net_cents"] == 30_000
    assert draft(db, db.ent, date(2031, 3, 17), date(2031, 3, 23))[0] == {}


def test_two_companies_make_two_settlements_and_costs_stay_home(db):
    other = db.v("insert into entities (name, short_name) values ('T24 Other LLC', 'T24B') returning id")
    t3, carl = db.truck("T24-3", "owner_op"), db.person("T24 Carl", "owner")
    db.assign(t3, carl, db.owner_tier)
    db.c.execute("insert into recurring_costs (truck_id, type, amount_cents, frequency, charge_to, start_date) values (%s,'insurance',10000,'per_period','owner','2031-01-01')", (t3,))
    db.load(t3, None, 100_000)
    db.load(t3, None, 50_000, entity_id=other)
    home, away = draft(db, db.ent, *W2)[0]["T24 Carl"], draft(db, other, *W2)[0]["T24 Carl"]
    assert (home["gross_cents"], home["deductions_cents"], home["net_cents"]) == (100_000, 10_000, 78_000)
    assert (away["gross_cents"], away["deductions_cents"], away["net_cents"]) == (50_000, 0, 44_000)
    assert "Home company is T24" in away["review_notes"]


def test_negative_week_is_collected_on_the_next_draft(db):
    t3, carl = db.truck("T24-3", "owner_op"), db.person("T24 Carl", "owner")
    db.assign(t3, carl, db.owner_tier)
    db.c.execute("insert into recurring_costs (truck_id, type, amount_cents, frequency, charge_to, start_date) values (%s,'truck_payment',50000,'one_time','owner','2031-03-04')", (t3,))
    first = draft(db, db.ent, *W1)[0]["T24 Carl"]
    assert first["net_cents"] == -50_000
    approve(db, first["id"])
    db.load(t3, None, 100_000)
    second = draft(db, db.ent, *W2)[0]["T24 Carl"]
    assert second["net_cents"] == 88_000 - 50_000
    db.c.execute("select app.recalc_settlement(%s)", (second["id"],))
    assert db.v("select net_cents from settlements where id = %s", second["id"]) == 38_000  # the database and the engine agree
    approve(db, second["id"])
    assert balance(db, carl, "carryover") == 0


def test_deposit_matching_query_runs(db):
    from ingest.matching import run
    cust = db.v("insert into customers (name) values ('T24 Broker') returning id")
    inv_id = db.v("insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date, status) values (%s,%s,'T24-DEP',%s,%s,'sent') returning id", db.ent, cust, D, D)
    db.c.execute("insert into invoice_lines (invoice_id, description, amount_cents) values (%s, 'Freight', 180000)", (inv_id,))
    inv = db.q("select invoice_id, customer_id, entity_id, balance_cents, issue_date from invoice_balances where invoice_id = %s", inv_id)[0]
    tx = db.bank(inv["balance_cents"], "Revenue", posted_date=inv["issue_date"], entity_id=inv["entity_id"])
    m = run(db.c, tx)["matches"][0]
    assert any([i["invoice_id"] for i in p["invoices"]] == [inv["invoice_id"]] for p in m["proposals"])


def test_heartbeat_is_for_the_worker_only(db):
    assert "Only the worker" in db.fails("select app.heartbeat('worker', 'ok', null)")
    db.c.execute("select set_config('app.worker', '1', true)")
    db.c.execute("select app.heartbeat('worker', 'ok', '{\"pid\": 1}')")
    assert db.v("select status from worker_heartbeats where worker = 'worker'") == "ok"
