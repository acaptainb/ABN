"""Tests for Plan features: lane rate floors & check calls (0051), public website & recruiting (0052), web push (0053), trailer loads & push dispatch (0054), trailer compliance & outbound mail queue (0055), and customer portal (0056)."""
import psycopg
import pytest

from ingest.tests.test_db_0024 import db, pytestmark as needs_db  # noqa: F401


@needs_db
def test_lane_floors_normalization_priority_and_check_calls(db):  # noqa: F811
    with pytest.raises(psycopg.errors.RaiseException, match="2-letter"):
        with db.c.transaction():
            db.c.execute("insert into lane_floors (origin_state, dest_state, min_flat_cents) values ('ILL', 'TX', 100000)")

    # Wildcard floor + exact lane floor + equipment-specific floor
    db.c.execute("insert into lane_floors (origin_state, dest_state, min_rate_per_mile_cents) values ('*', '*', 220)")
    db.c.execute("insert into lane_floors (origin_state, dest_state, min_flat_cents, min_rate_per_mile_cents) values ('il', 'tx', 250000, 260)")
    db.c.execute("insert into lane_floors (origin_state, dest_state, equipment, min_flat_cents) values ('IL', 'TX', 'Reefer 53', 280000)")

    # Exact state + equipment wins
    r1 = db.q("select * from app.lane_floor_check('IL', 'TX', 900, 260000, 'Reefer 53')")[0]
    assert r1["required_cents"] == 280000 and r1["short_cents"] == 20000 and r1["passes"] is False

    # Exact state without equipment uses max(min_flat 250000, 260 * 1000 = 260000)
    r2 = db.q("select * from app.lane_floor_check('IL', 'TX', 1000, 265000, 'Dry van')")[0]
    assert r2["required_cents"] == 260000 and r2["passes"] is True

    # Other lane falls back to wildcard '*' -> '*'
    r3 = db.q("select * from app.lane_floor_check('GA', 'FL', 500, 100000, null)")[0]
    assert r3["origin_state"] == "*" and r3["required_cents"] == 110000 and r3["passes"] is False

    # Structured check_call event allowed on load_events
    lid = db.load(db.t1, db.anna, 200_000)
    ev_id = db.v("insert into load_events (load_id, kind, body) values (%s, 'check_call', 'Location: I-80 Joliet · Reefer: 34°F') returning id", lid)
    assert ev_id > 0


@needs_db
def test_public_website_inquiries_and_hiring_workflow(db):  # noqa: F811
    # Unpublished site is hidden
    db.c.execute("insert into org_sites (slug, headline, published, hiring_open) values ('t52-carrier', 'Test Freight', false, true) "
                 "on conflict (org_id) do update set slug = excluded.slug, headline = excluded.headline, published = false, hiring_open = true")
    assert db.v("select app.public_site('t52-carrier')") is None

    # Publish site -> visible to anon/public_site, shows active entities only
    inactive_ent = db.v("insert into entities (name, short_name, active) values ('Retired LLC', 'RET', false) returning id")
    assert inactive_ent
    db.c.execute("update org_sites set published = true where slug = 't52-carrier'")
    site = db.v("select app.public_site('t52-carrier')")
    assert site["slug"] == "t52-carrier"
    carrier_names = [c["name"] for c in site["carriers"]]
    assert "T24 LLC" in carrier_names and "Retired LLC" not in carrier_names

    # Submit inquiry -> saved & notifies
    inq_id = db.v("select app.submit_site_inquiry('t52-carrier', 'quote', 'Broker Jane', 'TQL', 'jane@tql.com', '', 'CHI->DAL', 'Need 53 reefer tomorrow')")
    assert inq_id > 0
    assert db.v("select count(*) from notifications where kind = 'website_inquiry' and dedupe_key = %s", f"inquiry:{inq_id}") == 1

    # Submit driver application & hire -> creates people record
    app_id = db.v("select app.submit_driver_application('t52-carrier', 'Alex Driver', '555-010-2000', 'alex@drv.test', 'IL9988', 'IL', 4, 'solo', 'Chicago', 'IL', 'Reefer exp')")
    assert app_id > 0
    pid = db.v("select app.hire_driver_application(%s, %s, 'driver')", app_id, db.ent)
    assert pid > 0
    assert db.v("select full_name from people where id = %s", pid) == "Alex Driver"
    assert db.v("select status from driver_applications where id = %s", app_id) == "hired"

    # Closed careers rejects applications
    db.c.execute("update org_sites set hiring_open = false where slug = 't52-carrier'")
    with pytest.raises(psycopg.errors.RaiseException, match="closed"):
        with db.c.transaction():
            db.c.execute("select app.submit_driver_application('t52-carrier', 'Late Applicant', '555-010-9999', '', '', '', null, 'solo', '', '', '')")


@needs_db
def test_push_subscriptions_rls_and_prefs(db):  # noqa: F811
    drv_role = db.v("insert into roles (key, name, perms) values ('drv53', 'Driver', '{portal.view}') returning id")
    drv_uid = db.v("insert into users (email, name, password_hash, role_id, person_id) values ('drv53@x.test', 'Drv53', 'x', %s, %s) returning id", drv_role, db.anna)

    owner_sub = db.v("insert into push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/owner', 'p1', 'a1') returning id")
    assert owner_sub > 0

    db.c.execute("select set_config('app.user_id', %s, true)", (str(drv_uid),))
    assert db.q("select id from push_subscriptions") == []
    drv_sub = db.v("insert into push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/drv', 'p2', 'a2') returning id")
    assert {r["id"] for r in db.q("select id from push_subscriptions")} == {drv_sub}

    # notification_prefs.push defaults to false
    db.c.execute("insert into notification_prefs (kind, in_app) values ('alerts', true)")
    assert db.v("select push from notification_prefs where user_id = %s and kind = 'alerts'", drv_uid) is False


@needs_db
def test_trailer_loads_and_push_dispatch(db):  # noqa: F811
    tid = db.truck("54")
    tr_id = db.v("insert into trailers (number, type, owned_by, truck_id) values ('TR54', 'reefer', 'company', %s) returning id", tid)
    lid = db.v(
        "insert into loads (source, trip_id, load_id, load_number, entity_id, truck_id, trailer_id, revenue_cents, pu_date, status, dispatch_status) "
        "values ('dispatch', 'L54', '', 'L54', %s, %s, %s, 200000, current_date, 'completed', 'assigned') returning id",
        db.ent, tid, tr_id,
    )
    assert db.v("select trailer_id from loads where id = %s", lid) == tr_id

    # Push queue RPCs require app.worker = '1'
    with pytest.raises(psycopg.errors.RaiseException, match="worker only"):
        with db.c.transaction():
            db.c.execute("select * from app.pending_push_deliveries(10)")

    # Sub + push opt-in (using real abn_app role on db.owner) + unread notification -> pending delivery
    owner_uid = db.owner
    org_id = db.v("select app.org_id()")
    sub_id = db.v("insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (%s, 'https://fcm.googleapis.com/dispatch54', 'p54', 'a54') returning id", owner_uid)
    db.c.execute(
        "insert into notification_prefs (kind, in_app, push) values ('alerts', true, true) "
        "on conflict (user_id, kind) do update set push = true",
    )
    db.c.execute("reset role")
    nid = db.v(
        "insert into notifications (org_id, user_id, kind, title, body, link, severity, dedupe_key) "
        "values (%s, %s, 'alerts', 'Test alert 54', 'Body 54', '/alerts', 'warn', 'test54:push') returning id",
        org_id, owner_uid,
    )
    db.c.execute("set local role abn_app")

    db.c.execute("select set_config('app.worker', '1', true)")
    rows = db.q("select * from app.pending_push_deliveries(50)")
    matched = [r for r in rows if r["notification_id"] == nid and r["sub_id"] == sub_id]
    assert len(matched) == 1

    # Transient failure keeps last_error, gone deactivates sub, mark_push_sent clears queue
    db.c.execute("select app.mark_push_sub_result(%s, false, false, 'timeout')", (sub_id,))
    assert db.v("select last_error from push_subscriptions where id = %s", sub_id) == "timeout"
    assert db.v("select active from push_subscriptions where id = %s", sub_id) is True

    db.c.execute("select app.mark_push_sub_result(%s, false, true, '410 Gone')", (sub_id,))
    assert db.v("select active from push_subscriptions where id = %s", sub_id) is False

    db.c.execute("select app.mark_push_sent(%s)", (nid,))
    assert db.v("select push_sent_at is not null from notifications where id = %s", nid) is True
    assert [r for r in db.q("select * from app.pending_push_deliveries(50)") if r["notification_id"] == nid] == []


@needs_db
def test_trailer_compliance(db):  # noqa: F811
    tr_id = db.v(
        "insert into trailers (number, type, owned_by, vin, license_plate, registration_expires, inspection_expires, status) "
        "values ('TR55', 'reefer', 'company', '1GRAA0620X55', 'PL55', current_date + 10, current_date + 180, 'available') returning id",
    )
    exp = db.q("select kind, label, item from expirations where kind = 'trailer' and ref_id = %s", tr_id)
    assert len(exp) == 2
    assert {r["item"] for r in exp} == {"Registration", "Annual inspection"}

    db.c.execute("select app.make_notifications()")
    assert db.v("select count(*) from notifications where link = %s and kind = 'expiring'", f"/admin/trailers/{tr_id}") == 1


@needs_db
def test_customer_portal_scoping_and_revocation(db):  # noqa: F811
    cust_a = db.v("insert into customers (name, kind, mc, email) values ('Customer Alpha', 'broker', 'MC111', 'alpha@x.test') returning id")
    cust_b = db.v("insert into customers (name, kind, mc) values ('Customer Beta', 'broker', 'MC222') returning id")
    l_a = db.v(
        "insert into loads (source, trip_id, load_id, load_number, entity_id, customer_id, revenue_cents, pu_date, status, dispatch_status) "
        "values ('dispatch', 'LA56', '', 'LA56', %s, %s, 310000, current_date, 'completed', 'in_transit') returning id",
        db.ent, cust_a,
    )
    db.v(
        "insert into loads (source, trip_id, load_id, load_number, entity_id, customer_id, revenue_cents, pu_date, status, dispatch_status) "
        "values ('dispatch', 'LB56', '', 'LB56', %s, %s, 999900, current_date, 'completed', 'in_transit') returning id",
        db.ent, cust_b,
    )
    inv_a = db.v(
        "insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date, status, sent_at) "
        "values (%s, %s, 'INV-56-A', current_date, current_date + 30, 'sent', now()) returning id",
        db.ent, cust_a,
    )
    db.c.execute("insert into invoice_lines (invoice_id, load_id, description, amount_cents) values (%s, %s, 'Freight', 310000)", (inv_a, l_a))

    token = db.v("select app.create_customer_portal_link(%s, 30)", cust_a)
    assert len(token) >= 40
    # Repeated call returns active token
    assert db.v("select app.create_customer_portal_link(%s, 30)", cust_a) == token

    # Portal sees only Customer Alpha's load/invoice, never revenue or Customer Beta
    portal = db.v("select app.customer_portal(%s)", token)
    assert portal["customer"]["name"] == "Customer Alpha"
    assert [l["load_number"] for l in portal["loads"]] == ["LA56"]
    assert "revenue_cents" not in portal["loads"][0]
    assert [i["invoice_number"] for i in portal["invoices"]] == ["INV-56-A"]
    assert portal["invoices"][0]["balance_cents"] == 310000

    # Revoking blocks access immediately
    db.c.execute("update customer_portal_links set revoked_at = now() where token = %s", (token,))
    assert db.v("select app.customer_portal(%s)", token) is None
