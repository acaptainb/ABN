"""Migration 0049: announcements in the app and in Telegram. Rolled back; see test_db_0024."""
from ingest import telegram_bot as tb
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401
from ingest.tests.test_safety import act_as, user
from ingest.tests.test_telegram import DRIVER, STRANGER, phone  # noqa: F401


def send(f, audience="drivers", confirm=True, **kw):
    cols = {"title": "Winter chains", "body": "Carry chains from Friday on.", "audience": audience, "needs_confirm": confirm, **kw}
    return f.v(f"insert into announcements ({','.join(cols)}) values ({','.join(['%s'] * len(cols))}) returning id", *cols.values())


def status(f, i):
    return {r["name"]: r for r in f.q("select * from app.announcement_status(%s)", i)}


def mine(f, uid):
    act_as(f, uid)
    out = [r["id"] for r in f.q("select id from app.my_announcements()")]
    act_as(f, f.owner)
    return out


def test_who_gets_it(db):  # noqa: F811
    anna, office = user(db, "{portal.view}", db.anna), user(db, "{dispatch.view}")
    other = db.v("insert into entities (name, short_name) values ('T49 LLC', 'T49') returning id")
    drivers, staff, all_, theirs = send(db), send(db, "office"), send(db, "everyone"), send(db, entity_id=other)
    assert set(mine(db, anna)) == {drivers, all_} and set(mine(db, office)) == {staff, all_}
    s = status(db, drivers)
    assert (s["T24 Anna"]["has_login"], s["T24 Bob"]["has_login"], s["T24 Bob"]["has_telegram"]) == (True, False, False)      # Bob can't be reached: the sender sees it
    assert "T24 Anna" not in status(db, theirs)
    assert db.q("select link from notifications where user_id = %s", anna) == []                  # nobody reads another person's notifications
    act_as(db, anna)
    assert db.v("select link from notifications where dedupe_key = %s", f"ann:{drivers}") == "/portal"
    assert db.q("select * from announcements") == [] and db.q("select * from app.announcement_status(%s)", drivers) == []
    assert db.fails("insert into announcements (title, body, audience) values ('x', 'y', 'everyone')")


def test_confirm_withdraw_and_fixed_text(db):  # noqa: F811
    anna, office = user(db, "{portal.view}", db.anna), user(db, "{dispatch.view}")
    i = send(db)
    act_as(db, office)
    assert db.v("select app.confirm_announcement(%s)", i) is False                              # not meant for them
    act_as(db, anna)
    assert db.v("select app.confirm_announcement(%s)", i) and db.v("select app.confirm_announcement(%s)", i)
    assert db.v("select count(*) from notifications where dedupe_key = %s and read_at is null", f"ann:{i}") == 0
    act_as(db, db.owner)
    assert status(db, i)["T24 Anna"]["via"] == "app" and status(db, i)["T24 Bob"]["confirmed_at"] is None
    assert "permission denied" in db.fails("update announcements set body = 'Something else' where id = %s", i)
    db.c.execute("update announcements set withdrawn_at = now() where id = %s", (i,))
    assert mine(db, anna) == []
    act_as(db, anna)
    assert db.v("select count(*) from notifications where dedupe_key = %s", f"ann:{i}") == 0


def test_telegram(phone):  # noqa: F811
    f = phone.f
    phone.link(f.anna)
    phone.tap(tb.LangCb(lang="en").pack())
    i, gone = send(f), send(f, title="Wrong one")
    f.c.execute("update announcements set withdrawn_at = now() where id = %s", (gone,))
    out = phone.outbox()
    assert list(out) == [DRIVER] and "Carry chains" in out[DRIVER] and "Wrong one" not in out[DRIVER]
    assert phone.outbox() == {}
    assert phone.tap(tb.ReadCb(ann=gone).pack()) == ["This message was withdrawn."]
    assert phone.tap(tb.ReadCb(ann=i).pack(), chat=STRANGER) == ["Ин хабар бекор шудааст."]
    assert phone.tap(tb.ReadCb(ann=i).pack()) == ["✅ Thank you"]
    assert status(f, i)["T24 Anna"]["via"] == "telegram"


def test_one_reminder_the_next_day(phone, db):  # noqa: F811
    f = phone.f
    anna, bob = user(f, "{portal.view}", f.anna), user(f, "{portal.view}", f.bob)
    f.c.execute("insert into settings (key, value) values ('timezone', to_jsonb((select name from pg_timezone_names where extract(hour from now() at time zone name) = 12 and name like 'Etc/%%' limit 1)))"
                " on conflict (org_id, key) do update set value = excluded.value")
    i = send(f, created_at="2020-01-01")                                                        # older than the window: never
    f.c.execute("update notifications set read_at = now()")
    j = f.v("insert into announcements (title, body, audience, needs_confirm, created_at) values ('T', 'B', 'drivers', true, now() - interval '21 hours') returning id")
    act_as(f, anna)
    f.c.execute("select app.confirm_announcement(%s)", (j,))
    f.c.execute("select app.run_announcements()")
    assert f.v("select count(*) from notifications where dedupe_key = %s", f"ann:{j}:2") == 0
    act_as(f, bob)
    assert f.v("select title from notifications where dedupe_key = %s", f"ann:{j}:2") == "Please confirm: T" and i
    assert f.v("select app.run_announcements()") == 0
