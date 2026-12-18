"""Migration 0071: the Samsara token never leaves the worker, and Samsara data stays inside its company."""
from ingest.tests.test_db_0024 import db  # noqa: F401  (fixture)

TOKEN = "samsara_api_test_not_a_real_token"


def account(db, label="T71"):
    return db.v("insert into samsara_accounts (label, api_token) values (%s, %s) returning id", label, TOKEN)


def test_web_app_sets_the_token_but_never_reads_it(db):
    a = account(db)
    assert db.q("select id, label, status from samsara_accounts where id = %s", a)[0]["status"] == "new"
    assert "permission denied" in db.fails("select api_token from samsara_accounts")
    assert "permission denied" in db.fails("select * from samsara_accounts")
    assert db.v("select app.samsara_token(%s)", a) is None                     # not the worker
    db.c.execute("select set_config('app.worker', '1', true)")
    assert db.v("select app.samsara_token(%s)", a) == TOKEN
    db.c.execute("update samsara_accounts set active = false where id = %s", (a,))
    assert db.v("select app.samsara_token(%s)", a) is None                     # switched off means no access


def test_the_token_is_not_in_the_audit_log(db):
    a = account(db)
    db.c.execute("update samsara_accounts set api_token = %s, label = 'T71b' where id = %s", (TOKEN + "2", a))
    db.c.execute("reset role")
    rows = db.q("select before, after from audit_log where table_name = 'samsara_accounts' and row_id = %s", a)
    assert len(rows) == 2 and TOKEN not in str(rows) and "api_token" not in str(rows)


def test_abn_ai_cannot_read_the_account(db):
    db.c.execute("set local role abn_ai")
    assert "permission denied" in db.fails("select label from samsara_accounts")
    assert "permission denied" in db.fails("select app.samsara_token(1)")


def test_one_samsara_vehicle_per_truck_and_a_match_needs_a_truck(db):
    a = account(db)
    add = "insert into samsara_vehicles (account_id, samsara_id, name, truck_id, match) values (%s, %s, 'x', %s, %s)"
    db.c.execute(add, (a, "v1", db.t1, "confirmed"))
    db.c.execute(add, (a, "v2", db.t1, "suggested"))
    assert "samsara_vehicles_one_per_truck" in db.fails(add, a, "v3", db.t1, "confirmed")
    assert "check" in db.fails(add, a, "v4", None, "confirmed")


def test_other_companies_see_nothing_and_cannot_be_pointed_at(db):
    a = account(db)
    db.c.execute("insert into truck_faults (truck_id, code, first_seen_at, last_seen_at) values (%s, 'SPN 1 FMI 2', now(), now())", (db.t1,))
    db.c.execute("reset role")
    org = db.v("insert into orgs (name) values ('T71 other company') returning id")
    assert db.fails("insert into samsara_vehicles (org_id, account_id, samsara_id) values (%s, %s, 'v9')", org, a)
    assert db.fails("insert into truck_faults (org_id, truck_id, code, first_seen_at, last_seen_at) values (%s, %s, 'P1', now(), now())", org, db.t1)
    db.c.execute("set local role abn_app")
    db.c.execute("select set_config('app.user_id', '0', true)")                # nobody signed in
    for t in ("samsara_feeds", "samsara_vehicles", "samsara_drivers", "truck_faults", "truck_inspections", "inspection_defects", "external_maintenance", "driver_clocks"):
        assert db.q(f"select * from {t}") == [], t


def test_work_orders_do_not_touch_profit_or_dispatch(db):
    load = db.load(db.t1, db.anna, 100_000)
    before = db.q("select * from truck_month_pnl where truck_id = %s", db.t1)
    db.c.execute("insert into external_maintenance (what, external_id, truck_id, title, status, cost_cents, opened_on) values ('work_order', 'w1', %s, 'Brakes', 'open', 99900, current_date)", (db.t1,))
    assert load and db.q("select * from truck_month_pnl where truck_id = %s", db.t1) == before
    assert db.v("select status from trucks where id = %s", db.t1) == "available"
