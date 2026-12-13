"""Migration 0046: driver and truck files. Rolled back; see test_db_0024."""
from datetime import date, timedelta

from ingest.insights import dot_files
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401

T = date.today()
ago = lambda n: T - timedelta(days=n)  # noqa: E731


def paper(db, kind, person=None, truck=None, issued=None, expires=None):  # noqa: F811
    return db.v("""insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, person_id, truck_id, issued_on, expires_on)
                   values (%s, %s, 't', 'f', 'application/pdf', 1, 'x', 'x', %s, %s, %s, %s) returning id""", "driver" if person else "truck", kind, person, truck, issued, expires)


def status(db, subject, i):  # noqa: F811
    return {r["key"]: r["status"] for r in db.q("select key, status from dot_file where subject = %s and subject_id = %s", subject, i)}


def test_driver_file(db):  # noqa: F811
    db.c.execute("update people set hire_date = %s, license_expires = %s, medical_card_expires = %s where id = %s", (ago(60), T + timedelta(days=400), ago(1), db.anna))
    assert status(db, "driver", db.anna) == {"application": "missing", "mvr": "missing", "road_test": "missing", "annual_review": "ok", "medical_card": "expired", "license": "no_copy",
                                             "clearinghouse": "missing", "drug_test": "missing"}          # hired two months ago: no yearly review yet
    paper(db, "license", db.anna)
    paper(db, "application", db.anna)
    old = paper(db, "mvr", db.anna, issued=ago(370))
    paper(db, "medical_card", db.anna, expires=T + timedelta(days=10))                                    # the new card, not typed on the record yet
    got = status(db, "driver", db.anna)
    assert (got["license"], got["road_test"], got["application"], got["mvr"], got["medical_card"]) == ("ok", "ok", "ok", "expired", "due_soon")
    paper(db, "mvr", db.anna, issued=ago(5))
    assert status(db, "driver", db.anna)["mvr"] == "ok" and old
    db.c.execute("update people set hire_date = %s where id = %s", (ago(500), db.anna))
    assert status(db, "driver", db.anna)["annual_review"] == "missing"


def test_truck_file_and_settings(db):  # noqa: F811
    assert "lease" not in status(db, "truck", db.t1)
    db.c.execute("update trucks set ownership = 'owner_op', inspection_expires = %s where id = %s", (T + timedelta(days=200), db.t1))
    got = status(db, "truck", db.t1)
    assert got["lease"] == "missing" and got["inspection"] == "no_copy"
    paper(db, "inspection", truck=db.t1, issued=ago(20))
    assert status(db, "truck", db.t1)["inspection"] == "ok"
    db.c.execute("insert into compliance_settings (key, active) values ('lease', false)")
    assert "lease" not in status(db, "truck", db.t1)
    db.c.execute("update trucks set active = false where id = %s", (db.t1,))
    assert status(db, "truck", db.t1) == {}


def test_one_finding_for_all():
    rows = [dict(subject="driver", label="Ann", missing=2, expired=0), dict(subject="truck", label="5", missing=0, expired=1), dict(subject="truck", label="6", missing=0, expired=0)]
    got = dot_files(rows)
    assert len(got) == 1 and got[0]["title"].startswith("2 of 3") and got[0]["body"] == "First: Truck 5 (1 expired); Ann (2 missing)." and got[0]["severity"] == "warn"
    assert dot_files(rows[2:]) == []
