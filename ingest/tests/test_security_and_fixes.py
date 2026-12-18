"""Regression tests for security/RLS fixes (0050), importers, rules, and settlements."""
from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace

import psycopg
import pytest

from ingest.common import Mapping, RowError, data_rows, read_table
from ingest.importers.bank import BankImporter
from ingest.importers.eld import EldImporter
from ingest.importers.fuel import TcsImporter
from ingest.importers.tolls import TollImporter
from ingest.rules import f1_tank, f6_card
from ingest.settlements.engine import RecurringCost, due_in_period
from ingest.settlements.runner import _reimbursements
from ingest.tests.test_assignment_rules import new_load
from ingest.tests.test_db_0024 import db, pytestmark as needs_db  # noqa: F401


@needs_db
def test_employees_edit_cannot_touch_owner_or_role_admin(db):  # noqa: F811
    org_id = db.v("select app.org_id()")
    hr_role = db.v("insert into roles (key, name, perms) values ('hr_clerk', 'HR clerk', '{employees.view,employees.edit}') returning id")
    drv_role = db.v("insert into roles (key, name, perms) values ('drv_only', 'Driver', '{portal.view}') returning id")
    mgr_role = db.v("insert into roles (key, name, perms) values ('role_mgr', 'Role admin', '{employees.view,employees.manage}') returning id")
    owner_role = db.v("select id from roles where org_id = %s and is_owner limit 1", org_id)
    hr_uid = db.v("insert into users (email, name, password_hash, role_id) values ('hr@x.test', 'HR', 'x', %s) returning id", hr_role)
    drv_uid = db.v("insert into users (email, name, password_hash, role_id, person_id) values ('drv50@x.test', 'Drv', 'x', %s, %s) returning id", drv_role, db.anna)

    db.c.execute("select set_config('app.user_id', %s, true)", (str(hr_uid),))

    # HR can still create/invite regular driver users
    ok_uid = db.v("insert into users (email, name, password_hash, role_id) values ('newdrv@x.test', 'New Drv', 'x', %s) returning id", drv_role)
    assert ok_uid
    db.c.execute("insert into auth_tokens (user_id, kind, token_hash, expires_at) values (%s, 'invite', 'tok_drv_ok', now() + interval '1 day')", (drv_uid,))

    # HR CANNOT create an owner or employees.manage user
    for bad_role, mail in ((owner_role, "fakeowner@x.test"), (mgr_role, "fakemgr@x.test")):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with db.c.transaction():
                db.c.execute("insert into users (email, name, password_hash, role_id) values (%s, 'Bad', 'x', %s)", (mail, bad_role))

    # HR CANNOT promote an existing user to owner or employees.manage
    for bad_role in (owner_role, mgr_role):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with db.c.transaction():
                db.c.execute("update users set role_id = %s where id = %s", (bad_role, drv_uid))

    # HR CANNOT modify an existing owner or issue a reset token for an owner
    n_upd = db.c.execute("update users set name = 'Hacked' where id = %s", (db.owner,)).rowcount
    assert n_upd == 0
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        with db.c.transaction():
            db.c.execute("insert into auth_tokens (user_id, kind, token_hash, expires_at) values (%s, 'reset', 'tok_owner_bad', now() + interval '1 day')", (db.owner,))


@needs_db
def test_driver_portal_cannot_read_rate_con_or_invoice_docs_or_chunks(db):  # noqa: F811
    drv_role = db.v("insert into roles (key, name, perms) values ('drv_p50', 'Driver', '{portal.view}') returning id")
    drv_uid = db.v("insert into users (email, name, password_hash, role_id, person_id) values ('drvp50@x.test', 'Drv50', 'x', %s, %s) returning id", drv_role, db.anna)
    load = new_load(db, db.t1, db.anna, status="assigned")

    rate_doc = db.v(
        "insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id) "
        "values ('load', 'rate_con', 'Secret Rate Con', 'rc.pdf', 'application/pdf', 100, 'sha_rc_50', '/tmp/rc50.pdf', %s) returning id",
        load,
    )
    inv_doc = db.v(
        "insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id) "
        "values ('load', 'invoice', 'Secret Invoice', 'inv.pdf', 'application/pdf', 100, 'sha_inv_50', '/tmp/inv50.pdf', %s) returning id",
        load,
    )
    pod_doc = db.v(
        "insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id, person_id, source) "
        "values ('load', 'pod', 'Signed POD', 'pod.jpg', 'image/jpeg', 100, 'sha_pod_50', '/tmp/pod50.jpg', %s, %s, 'driver') returning id",
        load, db.anna,
    )
    db.v("insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, truck_id) "
         "values ('truck', 'other', 'Truck loan', 'loan.pdf', 'application/pdf', 100, 'sha_loan_50', '/tmp/loan50.pdf', %s) returning id", db.t1)
    db.c.execute("select set_config('app.worker', '1', true)")
    for did, txt in ((rate_doc, "Broker rate $9999"), (inv_doc, "Invoice $9999"), (pod_doc, "Signed at dock")):
        db.c.execute(
            "insert into document_chunks (document_id, seq, page_no, text, text_at) values (%s, 0, 1, %s, now())",
            (did, txt),
        )

    db.c.execute("select set_config('app.worker', '0', true)")
    db.c.execute("select set_config('app.user_id', %s, true)", (str(drv_uid),))
    seen_docs = {r["id"] for r in db.q("select id from documents")}
    assert seen_docs == {pod_doc}
    seen_chunks = {r["document_id"] for r in db.q("select document_id from document_chunks")}
    assert seen_chunks == {pod_doc}


@needs_db
def test_reimbursements_not_doubled_for_owner_plus_driver(db):  # noqa: F811
    t3 = db.truck("T50-TEAM", ownership="owner_op")
    drv_p = db.person("Team Driver")
    owner_p = db.person("Owner Bob", role="owner")
    db.assign(t3, drv_p, seat="team_a")
    db.assign(t3, owner_p, tier=db.owner_tier, seat="team_b")
    load = db.load(t3, drv_p, 100_000, status="completed")
    db.c.execute("insert into load_expenses (load_id, kind, amount_cents, paid_by, billable, reimburse) values (%s, 'lumper', 12500, 'driver', true, true)", (load,))

    drv_reimb = _reimbursements(db.c, drv_p, [load])
    own_reimb = _reimbursements(db.c, owner_p, [load])
    assert len(drv_reimb) == 1 and drv_reimb[0].amount_cents == 12500
    assert own_reimb == []


def test_fuel_split_rounding_and_side_by_side_guards():
    m_one = Mapping({"amount": 0, "product": 1, "gallons": 2, "tractor_gal": 3, "reefer_gal": 4, "ppu": 5}, [], 0)
    # 50.0046 + 10.0046 = 60.0092 vs 59.9994 (diff 0.0098 <= 0.01 before rounding, but 50.005 + 10.005 - 59.999 = 0.011 > 0.01 after numeric(9,3))
    with pytest.raises(RowError):
        TcsImporter.one_product(m_one, ["200.00", "ULSD", "59.9994", "50.0046", "10.0046", "3.33"])
    # Refund with mismatched sign on tractor_gal
    with pytest.raises(RowError):
        TcsImporter.one_product(m_one, ["-40.00", "ULSD", "-10", "10", "-20", "4.00"])

    m_wide = Mapping({"amount": 0, "tractor_amt": 1, "tractor_gal": None, "reefer_amt": 2, "reefer_gal": 3, "def_amt": None, "def_gal": None, "cash_amt": None, "gallons": 4}, [], 0)
    recs = TcsImporter.side_by_side(m_wide, ["120.00", "0", "120.00", "30", "30"])
    assert len(recs) == 1 and recs[0]["product"] == "reefer" and recs[0]["amount_cents"] == 12000


def test_bank_vendor_payment_word_and_blank_debit_credit(tmp_path):
    p = tmp_path / "card.csv"
    p.write_text(
        "Trans. Date,Description,Amount\n"
        "12/01/2026,INSURANCE PAYMENT,-500.00\n"
        "12/02/2026,PILOT FUEL,-250.00\n"
    )
    ctx = SimpleNamespace(account={"id": 1, "entity_id": 1, "kind": "credit_card", "import_format": "generic", "is_business": True}, cache={}, warnings=[])
    rows, imp = read_table(p), BankImporter()
    m = imp.mapping(rows, ctx)
    got = [imp.parse(m, r, ctx)[0]["amount_cents"] for _, r in data_rows(rows, m)]
    assert got == [-50000, -25000]

    p2 = tmp_path / "blank.csv"
    p2.write_text("Date,Description,Debit,Credit\n12/01/2026,NO AMOUNT,,\n")
    rows2 = read_table(p2)
    m2 = imp.mapping(rows2, ctx)
    with pytest.raises(RowError):
        for _, r in data_rows(rows2, m2):
            imp.parse(m2, r, ctx)


def test_eld_wide_excludes_matched_cols_from_states(tmp_path):
    p = tmp_path / "eld.csv"
    p.write_text("10/01/2026 - 12/31/2026\nUnit,IL,TX\n101,400,600\n")
    rows = read_table(p)
    imp = EldImporter()
    ctx = SimpleNamespace(cache={}, warnings=[])
    imp.mapping(rows, ctx)
    assert 0 not in ctx.cache["states"]
    assert set(ctx.cache["states"].values()) == {"IL", "TX"}


def test_toll_preserves_explicit_offset():
    imp = TollImporter()
    ctx = SimpleNamespace(cache={"toll_sign": 1, ("truck", "101"): 1}, warnings=[])
    m = Mapping({"transponder": 0, "plate": None, "unit": 1, "date": 2, "time": None, "posted": None, "agency": None, "plaza": 3, "state": 4, "amount": 5, "kind": None, "provider": None}, [], 0)
    rec = imp.parse(m, ["1234", "101", "2026-11-05T15:00:00Z", "Plaza A", "NY", "12.50"], ctx)[0]
    assert rec["ts"].utcoffset().total_seconds() == 0


def test_settlement_due_in_period_day_31_in_30_day_month():
    cost = RecurringCost(id=1, type="truck_payment", label="Truck payment", amount_cents=100000, frequency="monthly", start=date(2026, 1, 31), end=None)
    assert due_in_period(cost, date(2026, 4, 1), date(2026, 4, 30)) is True
    assert due_in_period(cost, date(2026, 2, 1), date(2026, 2, 28)) is True


def test_rules_central_tz_boundary():
    # 2026-03-31 20:00 CDT = 2026-04-01 01:00 UTC -> must be 2026-03-31 in America/Chicago
    ts_utc = datetime(2026, 4, 1, 1, 0, tzinfo=timezone.utc)
    f = dict(id=1, ts=ts_utc, product="diesel", gallons=Decimal("250"), tractor_gal=Decimal("250"), tank=Decimal("150"),
             amount_cents=100000, merchant="Pilot", card_last4="1234", truck_id=1, person_id=None, provider="TCS", lost_on=None)
    a1 = f1_tank.detect([f], {})
    assert len(a1) == 1 and a1[0].period_start == date(2026, 3, 31)
    a6 = f6_card.detect([f | {"truck_id": None}], {})
    assert len(a6) == 1 and a6[0].period_start == date(2026, 3, 31)


def test_the_worker_can_check_who_asked_for_an_ai_job(db):  # noqa: F811
    """The worker's plain connection has no user, so it sees no rows in users; the check must go through app.session_user_info."""
    import inspect

    from ingest import worker
    src = inspect.getsource(worker.ai_job_once)
    sql = next(line for line in src.splitlines() if "session_user_info" in line).strip().strip(',').strip('"')
    db.c.execute("select set_config('app.user_id', '', true)")
    assert db.c.execute("select count(*) n from users").fetchone()["n"] == 0
    assert db.c.execute(sql, (db.owner,)).fetchone() and not db.c.execute(sql, (0,)).fetchone()
