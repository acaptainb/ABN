"""Alerts over time, on the scratch database (rolled back): numbers are kept up to date, missing things close by themselves, people's decisions stay."""
from ingest.rules import run_rules
from ingest.rules.base import CLOSED
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401


def test_unlinked_card_alert_lives_and_closes(db, monkeypatch):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)

    def use(day, cents=40_000):
        db.c.execute("insert into fuel_tx (provider, card_last4, ts, product, gallons, amount_cents, state) values ('tcs', '7777', %s, 'diesel', 100, %s, 'IL')", (f"2031-03-{day} 12:00-05", cents))

    def alert():
        return db.q("select id, title, status, note, closed_by from alerts where dedupe_key like 'F6:tcs:7777%%'")
    use(10)
    assert run_rules(db.c, "2031-03")["by_rule"]["F6"] == 1
    assert "used once" in alert()[0]["title"]
    use(11)
    assert run_rules(db.c, "2031-03")["by_rule"]["F6"] == 0                # not a second alert…
    assert len(alert()) == 1 and "used 2 times" in alert()[0]["title"]     # …the same one, up to date
    db.c.execute("update fuel_tx set truck_id = %s where card_last4 = '7777'", (db.t1,))
    assert run_rules(db.c, "2031-03")["closed"] >= 1
    assert (alert()[0]["status"], alert()[0]["note"]) == ("explained", CLOSED)
    db.c.execute("update fuel_tx set truck_id = null where card_last4 = '7777'")
    run_rules(db.c, "2031-03")
    assert alert()[0]["status"] == "open"
    db.c.execute("update alerts set status = 'explained', note = 'my spare card', closed_by = %s where id = %s", (db.owner, alert()[0]["id"]))
    use(12)
    run_rules(db.c, "2031-03")
    assert alert()[0]["note"] == "my spare card" and alert()[0]["status"] == "explained"


def test_a_note_keeps_the_alert_open(db, monkeypatch):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)
    db.c.execute("insert into fuel_tx (provider, card_last4, ts, product, gallons, amount_cents, state) values ('tcs', '7777', '2031-03-10 12:00-05', 'diesel', 100, 1, 'IL')")
    run_rules(db.c, "2031-03")
    a = db.v("select id from alerts where dedupe_key like 'F6:tcs:7777%%'")
    db.c.execute("insert into alert_notes (alert_id, body) values (%s, 'asking the driver')", (a,))
    db.c.execute("update fuel_tx set truck_id = %s where card_last4 = '7777'", (db.t1,))
    run_rules(db.c, "2031-03")
    assert db.v("select status from alerts where id = %s", a) == "open"


def test_history_from_before_abn_is_not_reported(db, monkeypatch):  # noqa: F811
    """Loads imported from before the first settlement were paid outside ABN."""
    from datetime import date
    monkeypatch.setattr(db.c, "commit", lambda: None)
    old, new = db.load(db.t1, db.anna, 100_000, pu=date(2025, 3, 3), de=date(2025, 3, 4)), db.load(db.t1, db.anna, 100_000, pu=date(2025, 3, 20), de=date(2025, 3, 21))
    db.c.execute("insert into settlements (person_id, truck_id, entity_id, period_start, period_end, tier_percent) values (%s, %s, %s, '2025-03-17', '2025-03-23', 30)", (db.bob, db.t2, db.ent))
    run_rules(db.c, "2025-03")
    got = {r["dedupe_key"] for r in db.q("select dedupe_key from alerts where rule_code = 'R1' and truck_id = %s", db.t1)}
    assert got == {f"R1:{new}"} and old
