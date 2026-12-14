"""Tests for Plan features: lane rate floors & check calls (0051), public website & recruiting (0052), and web push (0053)."""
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
    db.c.execute("insert into org_sites (slug, headline, published, hiring_open) values ('t52-carrier', 'Test Freight', false, true)")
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

    owner_sub = db.v("insert into push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/owner', 'p1', 'a1') returning id")
    assert owner_sub > 0

    db.c.execute("select set_config('app.user_id', %s, true)", (str(drv_uid),))
    assert db.q("select id from push_subscriptions") == []
    drv_sub = db.v("insert into push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/drv', 'p2', 'a2') returning id")
    assert {r["id"] for r in db.q("select id from push_subscriptions")} == {drv_sub}

    # notification_prefs.push defaults to false
    db.c.execute("insert into notification_prefs (kind, in_app) values ('alerts', true)")
    assert db.v("select push from notification_prefs where user_id = %s and kind = 'alerts'", drv_uid) is False
