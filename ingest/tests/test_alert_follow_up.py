"""Migration 0044: recoveries, exceptions, reminders. Rolled back; see test_db_0024."""
from datetime import date, timedelta

import psycopg
import pytest

from ingest.rules import run_rules
from ingest.rules.base import Alert, excepted
from ingest.tests.test_db_0024 import D as DAY, db, pytestmark  # noqa: F401

T = date.today()


def alert(db, key, sev="high", cents=50_000, ago=2, person=None):  # noqa: F811
    db.c.execute("reset role")
    i = db.v("""insert into alerts (org_id, rule_code, severity, dedupe_key, title, amount_cents, person_id, created_at)
                values (app.org_id(), 'F1', %s, %s, %s, %s, %s, now() - make_interval(days => %s)) returning id""", sev, f"t44:{key}", f"T44 {key}", cents, person, ago)
    db.c.execute("set local role abn_app")
    return i


def refuses(db, text, sql, *a):  # noqa: F811
    with pytest.raises(psycopg.Error, match=text), db.c.transaction():
        db.c.execute(sql, a)


def test_recoveries_are_real_money_counted_once(db):  # noqa: F811
    a, b = alert(db, "a"), alert(db, "b")
    back, out = db.bank(30_000), db.bank(-30_000)
    add = "insert into recoveries (alert_id, kind, amount_cents, recovered_on, bank_tx_id, note) values (%s, 'refund', %s, current_date, %s, 'paid back')"
    refuses(db, "going out", add, a, 30_000, out)
    refuses(db, r"only \$300.00", add, a, 30_001, back)
    db.c.execute(add, (a, 30_000, back))
    refuses(db, "recoveries_bank_once", add, b, 10_000, back)
    db.c.execute("insert into recoveries (alert_id, kind, amount_cents, note) values (%s, 'cancelled', 7000, 'stopped the second payment')", (b,))
    owed = db.v("insert into person_ledger (person_id, ts, type, amount_cents, note) values (%s, current_date, 'adjustment', 4000, 'x') returning id", db.anna)
    db.c.execute("insert into recoveries (alert_id, kind, amount_cents, ledger_id, note) values (%s, 'deducted', 4000, %s, 'from pay')", (b, owed))
    s = db.q("select cases, amount_cents, proven_cents from savings_by_month where source = 'F1' and month = date_trunc('month', current_date)::date")[0]
    assert (s["cases"], s["amount_cents"], s["proven_cents"]) == (3, 41_000, 34_000)


def test_exception_fits_exactly():
    a = Alert("B1", "k", "900 sent to a payee", truck_id=1, amount_cents=-90_000, evidence={"rows": [{"description": "ZELLE TO Joe's Tires"}]})
    e = dict(rule_code="B1", truck_id=None, person_id=None, text_contains="joe's tires", max_cents=None, until=None)
    assert excepted(a, [e], T)
    for change in ({"rule_code": "B2"}, {"truck_id": 2}, {"text_contains": "other"}, {"max_cents": 80_000}, {"until": T - timedelta(days=1)}):
        assert not excepted(a, [{**e, **change}], T), change
    assert excepted(a, [{**e, "truck_id": 1, "max_cents": 90_000, "until": T}], T)


def test_exception_stops_new_alerts_until_removed(db, monkeypatch):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)
    db.c.execute("insert into fuel_tx (provider, card_last4, ts, product, gallons, amount_cents, state, truck_id) values ('tcs', '4444', %s, 'diesel', 400, 100, 'IL', %s)", (f"{DAY} 12:00-05", db.t1))
    refuses(db, "alert_exceptions", "insert into alert_exceptions (rule_code, reason) values ('F1', 'never mind')")            # a whole rule
    ex = db.v("insert into alert_exceptions (rule_code, truck_id, reason) values ('F1', %s, 'extra tank fitted') returning id", db.t1)
    count = lambda: db.v("select count(*) from alerts where rule_code = 'F1' and truck_id = %s", db.t1)  # noqa: E731
    assert run_rules(db.c, f"{DAY:%Y-%m}")["excused"] == 1 and count() == 0
    db.c.execute("update alert_exceptions set active = false where id = %s", (ex,))
    run_rules(db.c, f"{DAY:%Y-%m}")
    assert count() == 1


def test_one_reminder_a_day_until_someone_writes(db):  # noqa: F811
    from datetime import datetime, timezone
    db.c.execute("update alerts set status = 'explained', note = 'x' where status = 'open'")
    off = (12 - datetime.now(timezone.utc).hour + 12) % 24 - 12
    db.c.execute("insert into settings (key, value) values ('timezone', %s) on conflict (org_id, key) do update set value = excluded.value", (f'"Etc/GMT{-off:+d}"',))
    a, _, _ = alert(db, "old"), alert(db, "new", ago=0), alert(db, "small", sev="med")
    note = lambda: db.q("select title, body from notifications where dedupe_key like 'alertwait:%%' and user_id = %s", db.owner)  # noqa: E731
    db.c.execute("select app.run_alert_reminders()")
    db.c.execute("select app.run_alert_reminders()")
    assert len(note()) == 1 and note()[0]["title"].startswith("1 serious alert nobody") and "T44 old" in note()[0]["body"]
    db.c.execute("insert into alert_notes (alert_id, body) values (%s, 'calling the driver')", (a,))
    assert db.v("select app.run_alert_reminders()") == 0
