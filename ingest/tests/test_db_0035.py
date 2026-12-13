"""Migration 0035 behaviour: per-device session revocation and export audit logging."""
import json
from datetime import datetime, timedelta, timezone

import psycopg
import pytest

from ingest.tests.test_db_0024 import db, pytestmark as needs_db  # noqa: F401


@needs_db
def test_session_lifecycle_and_device_revocation(db):  # noqa: F811
    exp = datetime.now(timezone.utc) + timedelta(days=7)
    s1 = db.v("select app.create_session(%s, 'jti-laptop', 'Mozilla/5.0 Chrome/130.0', '10.0.0.1', %s)", db.owner, exp)
    s2 = db.v("select app.create_session(%s, 'jti-phone', 'Mozilla/5.0 iPhone Safari', '10.0.0.2', %s)", db.owner, exp)
    assert s1 and s2
    assert db.v("select app.check_session(%s, 'jti-laptop')", db.owner) is True
    assert db.v("select app.check_session(%s, 'jti-phone')", db.owner) is True
    assert db.v("select app.check_session(%s, null)", db.owner) is True

    # Revoke one device by id
    db.c.execute("select app.revoke_session(%s)", (s2,))
    assert db.v("select app.check_session(%s, 'jti-phone')", db.owner) is False
    assert db.v("select app.check_session(%s, 'jti-laptop')", db.owner) is True

    # Create a third session and revoke all others keeping jti-laptop
    s3 = db.v("select app.create_session(%s, 'jti-tablet', 'Mozilla/5.0 iPad', '10.0.0.3', %s)", db.owner, exp)
    assert s3
    n = db.v("select app.revoke_other_sessions('jti-laptop')")
    assert n == 1
    assert db.v("select app.check_session(%s, 'jti-tablet')", db.owner) is False
    assert db.v("select app.check_session(%s, 'jti-laptop')", db.owner) is True

    # Sign-out revokes current JTI
    db.c.execute("select app.revoke_session_jti(%s, 'jti-laptop')", (db.owner,))
    assert db.v("select app.check_session(%s, 'jti-laptop')", db.owner) is False

    # Expired session is rejected
    db.v("select app.create_session(%s, 'jti-old', 'curl/8.0', '127.0.0.1', %s)", db.owner, datetime.now(timezone.utc) - timedelta(minutes=1))
    assert db.v("select app.check_session(%s, 'jti-old')", db.owner) is False


@needs_db
def test_session_rls_isolates_users_and_export_audit_logs(db):  # noqa: F811
    exp = datetime.now(timezone.utc) + timedelta(days=7)
    role = db.v("insert into roles (key, name, perms) values ('t35_driver', 'T35 driver', '{portal.view}') returning id")
    drv = db.v("insert into users (email, name, password_hash, role_id, person_id) values ('t35d@x.test', 'T35D', 'x', %s, %s) returning id", role, db.anna)
    owner_sess = db.v("select app.create_session(%s, 'jti-owner-secret', 'Chrome', '1.1.1.1', %s)", db.owner, exp)
    drv_sess = db.v("select app.create_session(%s, 'jti-driver', 'Mobile', '2.2.2.2', %s)", drv, exp)
    assert owner_sess and drv_sess

    # Switch to driver: cannot see owner's session and cannot revoke it
    db.c.execute("select set_config('app.user_id', %s, true)", (str(drv),))
    visible_ids = {r["id"] for r in db.q("select id from user_sessions")}
    assert visible_ids == {drv_sess}
    db.c.execute("select app.revoke_session(%s)", (owner_sess,))
    assert db.v("select app.check_session(%s, 'jti-owner-secret')", db.owner) is True

    # Switch back to owner and test export/PII audit logging
    db.c.execute("select set_config('app.user_id', %s, true)", (str(db.owner),))
    db.c.execute(
        "select app.log_export('export_cpa', null, %s::jsonb)",
        (json.dumps({"type": "cpa", "file": "abn-cpa.csv", "rows": 42}),),
    )
    row = db.q(
        "select user_id, table_name, action, after from audit_log where table_name = 'exports' order by id desc limit 1",
    )[0]
    assert row["user_id"] == db.owner
    assert row["action"] == "export_cpa"
    assert row["after"] == {"type": "cpa", "file": "abn-cpa.csv", "rows": 42}

    # Unauthenticated caller cannot log or revoke
    db.c.execute("select set_config('app.user_id', '', true)")
    with pytest.raises(psycopg.errors.RaiseException):
        db.c.execute("select app.log_export('export_csv', null, '{}'::jsonb)")
