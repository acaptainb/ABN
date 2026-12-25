"""Tests for Admin -> Load fleet list (.xlsx upload, preview rollback, all-or-nothing commit, RLS)."""
from __future__ import annotations

import io
from datetime import date

import pytest
from openpyxl import Workbook, load_workbook

from ingest.importers.fleet_list import (
    DRIVER_HEADERS,
    TRAILER_HEADERS,
    TRUCK_HEADERS,
    build_template_bytes,
    run_fleet_list,
)
from ingest.tests.test_db_0024 import db, pytestmark  # noqa: F401


def _make_xlsx(tmp_path, name: str, trucks=(), drivers=(), trailers=()):
    wb = Workbook()
    ws_t = wb.active
    ws_t.title = "Trucks"
    ws_t.append(TRUCK_HEADERS)
    for r in trucks:
        ws_t.append(list(r))

    ws_d = wb.create_sheet("Drivers")
    ws_d.append(DRIVER_HEADERS)
    for r in drivers:
        ws_d.append(list(r))

    ws_tr = wb.create_sheet("Trailers")
    ws_tr.append(TRAILER_HEADERS)
    for r in trailers:
        ws_tr.append(list(r))

    p = tmp_path / name
    wb.save(p)
    return p


@pytest.fixture
def keep_tx(db, monkeypatch):  # noqa: F811
    monkeypatch.setattr(db.c, "commit", lambda: None)
    return db


def test_new_load_preview_then_commit(keep_tx, tmp_path):  # noqa: F811
    db = keep_tx
    p = _make_xlsx(
        tmp_path,
        "fleet.xlsx",
        trucks=[
            ("FL-101", "t24", "Company", 240, "01/15/2026", "1FUJGLDR5CSBM1001", 2022, "Freightliner", "Cascadia",
             "P101", "IL", "12/31/2027", "12/31/2027", "12/31/2027", "ELD-FL-101", "TOLL-FL-101", "0042", "8899", "Main truck"),
            ("FL-102", "T24 LLC", "Owner-operator", "200", date(2026, 2, 1), "", "", "", "",
             "", "", "01/01/2020", "", "", "", "", "", "", ""),  # expired registration -> warn only
            ("FL-103", "T24", "Company", 240, "01/10/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
        ],
        drivers=[
            ("FL Solo", "T24", "Company driver", "FL-101", "Solo", "01/15/2026", "Percent of load", 30, "01/10/2026",
             "", "555-0101", "IL", "12/31/2028", "12/31/2027", "Solo driver"),
            ("FL Owner", "t24 llc", "Owner-operator", "FL-102", "Solo", "02/01/2026", "Percent of load", 85, "02/01/2026",
             "", "", "", "", "", ""),
            ("FL Team One", "T24", "Company driver", "FL-103", "Team", "01/10/2026", "Per mile", 0.65, "01/05/2026",
             "Team One, T. One", "", "", "", "", ""),
            ("FL Team Two", "T24", "Company driver", "FL-103", "Team", "01/10/2026", "Percent of load", 20, "01/05/2026",
             "", "", "", "", "", ""),
        ],
        trailers=[
            ("FL-TR1", "Reefer", "Company", "FL-101", "TR100", "12/31/2027", "12/31/2027"),
            ("FL-TR2", "Dry van", "Leased", "", "", "", ""),
        ],
    )

    prev = run_fleet_list(db.c, p, mode="preview")
    assert prev["problems"] == [], prev
    assert any("FL-102" in w and "expired" in w for w in prev["warnings"])
    assert prev["summary"]["trucks_new"] == 3
    assert prev["summary"]["cards_new"] == 2
    assert prev["summary"]["drivers_new"] == 4
    assert prev["summary"]["trailers_new"] == 2
    # Preview saved nothing
    assert db.v("select count(*) from trucks where unit_no like 'FL-%%'") == 0
    assert db.v("select count(*) from people where full_name like 'FL %%'") == 0
    assert db.v("select count(*) from trailers where number like 'FL-%%'") == 0
    assert db.v("select count(*) from fuel_cards where last4 in ('0042', '8899')") == 0

    res = run_fleet_list(db.c, p, mode="commit")
    assert res.get("saved") is True, res
    assert db.v("select count(*) from trucks where unit_no like 'FL-%%'") == 3
    assert db.v("select count(*) from trailers where number like 'FL-%%'") == 2

    t101 = db.q("select id, eld_device_id, toll_transponder, tank_capacity_gal from trucks where unit_no = 'FL-101'")[0]
    assert t101["eld_device_id"] == "ELD-FL-101" and t101["toll_transponder"] == "TOLL-FL-101"
    cards = db.q("select provider, last4, start_date from fuel_cards where truck_id = %s order by provider", t101["id"])
    assert [(c["provider"], c["last4"], c["start_date"]) for c in cards] == [
        ("Mudflap", "8899", date(2026, 1, 15)),
        ("TCS", "0042", date(2026, 1, 15)),
    ]

    solo = db.q("select id from people where full_name = 'FL Solo'")[0]["id"]
    owner = db.q("select id, role, employment_type from people where full_name = 'FL Owner'")[0]
    team1 = db.q("select id, aliases from people where full_name = 'FL Team One'")[0]
    team2 = db.q("select id from people where full_name = 'FL Team Two'")[0]
    assert owner["role"] == "owner" and owner["employment_type"] == "owner_operator"
    assert team1["aliases"] == ["Team One", "T. One"]

    # Standard tier matched for FL Solo (30%) and FL Team Two (20%); overrides created for FL Owner (85%) & FL Team One ($0.65/mi)
    assert db.v("select count(*) from person_pay_overrides where person_id = %s", solo) == 0
    assert db.v("select count(*) from person_pay_overrides where person_id = %s", team2["id"]) == 0
    ov_owner = db.q("select basis, percent, reason from person_pay_overrides where person_id = %s", owner["id"])[0]
    assert ov_owner["basis"] == "percent" and float(ov_owner["percent"]) == 85.0 and ov_owner["reason"] == "From the fleet list"
    ov_t1 = db.q("select basis, rate_cents, reason from person_pay_overrides where person_id = %s", team1["id"])[0]
    assert ov_t1["basis"] == "per_mile" and float(ov_t1["rate_cents"]) == 65.0 and ov_t1["reason"] == "From the fleet list"

    seats = db.q("select p.full_name, a.seat from truck_assignments a join people p on p.id = a.person_id where p.full_name like 'FL Team%%' order by a.seat")
    assert [(s["full_name"], s["seat"]) for s in seats] == [("FL Team One", "team_a"), ("FL Team Two", "team_b")]
    assert db.v("select truck_id from trailers where number = 'FL-TR1'") == t101["id"]


def test_load_twice_is_same_and_empty_cells_never_erase(keep_tx, tmp_path):  # noqa: F811
    db = keep_tx
    p1 = _make_xlsx(
        tmp_path,
        "first.xlsx",
        trucks=[("FL-201", "T24", "Company", 240, "01/01/2026", "VIN201", 2023, "Volvo", "VNL", "PL1", "IL", "", "", "", "ELD201", "TOLL201", "1111", "", "Keep note")],
        drivers=[("FL Repeat", "T24", "Company driver", "FL-201", "Solo", "01/01/2026", "Percent of load", 32, "01/01/2026", "R. Driver", "555-2222", "IL", "", "", "Driver note")],
        trailers=[("FL-TR20", "Reefer", "Company", "FL-201", "TPL20", "", "")],
    )
    assert run_fleet_list(db.c, p1, mode="commit")["saved"] is True

    # Reload exact same file
    again = run_fleet_list(db.c, p1, mode="commit")
    assert again["saved"] is True
    assert [x["status"] for x in again["trucks"]] == ["same"]
    assert [x["status"] for x in again["cards"]] == ["same"]
    assert [x["status"] for x in again["drivers"]] == ["same"]
    assert [x["status"] for x in again["trailers"]] == ["same"]

    # Reload with blank optional cells and matching person by alias
    p2 = _make_xlsx(
        tmp_path,
        "blanks.xlsx",
        trucks=[("FL-201", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", "")],
        drivers=[("R. Driver", "T24", "Company driver", "FL-201", "Solo", "01/01/2026", "Percent of load", 32, "01/01/2026", "", "", "", "", "", "")],
        trailers=[("FL-TR20", "Reefer", "Company", "", "", "", "")],
    )
    res2 = run_fleet_list(db.c, p2, mode="commit")
    assert res2["saved"] is True
    t = db.q("select vin, make, notes from trucks where unit_no = 'FL-201'")[0]
    assert t["vin"] == "VIN201" and t["make"] == "Volvo" and t["notes"] == "Keep note"
    tr = db.q("select truck_id, license_plate from trailers where number = 'FL-TR20'")[0]
    assert tr["truck_id"] is not None and tr["license_plate"] == "TPL20"
    assert db.v("select count(*) from people where 'R. Driver' = any(aliases) or full_name = 'R. Driver'") == 1


def test_changed_pay_and_truck_preserves_history_and_allows_swap(keep_tx, tmp_path):  # noqa: F811
    db = keep_tx
    p1 = _make_xlsx(
        tmp_path,
        "v1.xlsx",
        trucks=[
            ("FL-301", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
            ("FL-302", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
        ],
        drivers=[
            ("FL Alpha", "T24", "Company driver", "FL-301", "Solo", "01/01/2026", "Percent of load", 30, "01/01/2026", "", "", "", "", "", ""),
            ("FL Beta", "T24", "Company driver", "FL-302", "Solo", "01/01/2026", "Per mile", 0.65, "01/01/2026", "", "", "", "", "", ""),
        ],
    )
    assert run_fleet_list(db.c, p1, mode="commit")["saved"] is True

    # Swap trucks on 04/01/2026 AND change pay for both (Alpha -> 35% override, Beta -> standard 30%)
    p2 = _make_xlsx(
        tmp_path,
        "v2.xlsx",
        trucks=[
            ("FL-301", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
            ("FL-302", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
        ],
        drivers=[
            ("FL Alpha", "T24", "Company driver", "FL-302", "Solo", "04/01/2026", "Percent of load", 35, "01/01/2026", "", "", "", "", "", ""),
            ("FL Beta", "T24", "Company driver", "FL-301", "Solo", "04/01/2026", "Percent of load", 30, "01/01/2026", "", "", "", "", "", ""),
        ],
    )
    prev = run_fleet_list(db.c, p2, mode="preview")
    assert prev["problems"] == [], prev
    assert all(d["status"] == "changed" for d in prev["drivers"])
    assert any("truck: FL-301 → FL-302" in c for c in prev["drivers"][0]["changes"])
    assert any("pay: 30% → 35%" in c for c in prev["drivers"][0]["changes"])

    res = run_fleet_list(db.c, p2, mode="commit")
    assert res["saved"] is True

    alpha_id = db.v("select id from people where full_name = 'FL Alpha'")
    beta_id = db.v("select id from people where full_name = 'FL Beta'")

    alpha_asgs = db.q("select t.unit_no, a.start_date, a.end_date from truck_assignments a join trucks t on t.id = a.truck_id where a.person_id = %s order by a.start_date", alpha_id)
    assert [(a["unit_no"], a["start_date"], a["end_date"]) for a in alpha_asgs] == [
        ("FL-301", date(2026, 1, 1), date(2026, 3, 31)),
        ("FL-302", date(2026, 4, 1), None),
    ]
    beta_ovs = db.q("select basis, percent, rate_cents, start_date, end_date from person_pay_overrides where person_id = %s order by start_date", beta_id)
    assert len(beta_ovs) == 1 and beta_ovs[0]["end_date"] == date(2026, 3, 31)

    # Historical pay_terms on Jan 15 vs Apr 15
    t301_tier = db.v("select pay_tier_id from truck_assignments where person_id = %s and start_date = '2026-01-01'", beta_id)
    old_terms = db.q("select * from app.pay_terms(%s, '2026-01-15', %s)", beta_id, t301_tier)[0]
    new_terms = db.q("select * from app.pay_terms(%s, '2026-04-15', %s)", beta_id, db.tier)[0]
    assert old_terms["basis"] == "per_mile" and float(old_terms["rate_cents"]) == 65.0
    assert new_terms["basis"] == "percent" and float(new_terms["percent"]) == 30.0


def test_problem_messages(keep_tx, tmp_path):  # noqa: F811
    db = keep_tx
    # 1. Missing required, unknown company, bad date, duplicates, 0.30 percent, unknown truck, 2 solo, 3 team
    p = _make_xlsx(
        tmp_path,
        "problems.xlsx",
        trucks=[
            ("", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
            ("FL-P1", "NoSuchCo", "Company", -5, "bad-date", "", "", "", "", "", "", "", "", "", "", "", "12", "", ""),
            ("FL-P1", "T24", "Company", 200, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
            ("FL-P2", "T24", "Company", 200, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
            ("FL-P3", "T24", "Company", 200, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", ""),
        ],
        drivers=[
            ("D1", "T24", "Company driver", "214", "Solo", "01/01/2026", "Percent of load", 0.30, "01/01/2026", "", "", "", "", "", ""),
            ("D2", "T24", "Company driver", "FL-P2", "Solo", "01/01/2026", "Percent of load", 30, "01/01/2026", "", "", "", "", "", ""),
            ("D3", "T24", "Company driver", "FL-P2", "Solo", "01/01/2026", "Percent of load", 30, "01/01/2026", "", "", "", "", "", ""),
            ("D4", "T24", "Company driver", "FL-P3", "Team", "01/01/2026", "Percent of load", 20, "01/01/2026", "", "", "", "", "", ""),
            ("D5", "T24", "Company driver", "FL-P3", "Team", "01/01/2026", "Percent of load", 20, "01/01/2026", "", "", "", "", "", ""),
            ("D6", "T24", "Company driver", "FL-P3", "Team", "01/01/2026", "Percent of load", 20, "01/01/2026", "", "", "", "", "", ""),
        ],
        trailers=[
            ("TR-DUP", "Reefer", "Company", "999", "", "", ""),
            ("TR-DUP", "Reefer", "Company", "", "", "", ""),
        ],
    )
    res = run_fleet_list(db.c, p, mode="preview")
    msgs = [x["message"] for x in res["problems"]]
    assert any("Trucks, row 2: Truck number is required" in m for m in msgs), msgs
    assert any('Trucks, row 3: company "NoSuchCo"' in m for m in msgs), msgs
    assert any("Trucks, row 3: Tank size must be a positive number" in m for m in msgs), msgs
    assert any("Trucks, row 3: In service since" in m and "valid date" in m for m in msgs), msgs
    assert any("Trucks, row 3: TCS card, last 4 must be 4 letters or digits" in m for m in msgs), msgs
    assert any("Trucks, row 4: truck FL-P1 is listed twice" in m for m in msgs), msgs
    assert any("Drivers, row 2: truck 214 isn't in the Trucks sheet" in m for m in msgs), msgs
    assert any("Drivers, row 2: pay amount 0.3" in m and "decimal" in m for m in msgs), msgs
    assert any("Drivers, row 4: truck FL-P2 already has a Solo driver" in m for m in msgs), msgs
    assert any("Drivers, row 7: truck FL-P3 already has two Team drivers" in m for m in msgs), msgs
    assert any("Trailers, row 2: truck 999 isn't in the Trucks sheet" in m for m in msgs), msgs
    assert any("Trailers, row 3: trailer TR-DUP is listed twice" in m for m in msgs), msgs

    # Non-xlsx file rejected
    bad = tmp_path / "not_excel.csv"
    bad.write_text("a,b\n1,2\n")
    assert "Only .xlsx" in run_fleet_list(db.c, bad, mode="preview")["error"]


def test_all_or_nothing_on_confirm(keep_tx, tmp_path):  # noqa: F811
    db = keep_tx
    p = _make_xlsx(
        tmp_path,
        "partial.xlsx",
        trucks=[("FL-ALL1", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", "")],
        drivers=[("Bad Driver", "T24", "Company driver", "NO-SUCH-TRUCK", "Solo", "01/01/2026", "Percent of load", 30, "01/01/2026", "", "", "", "", "", "")],
    )
    res = run_fleet_list(db.c, p, mode="commit")
    assert res.get("rolled_back") is True and "Nothing was saved" in res.get("error", "")
    assert db.v("select count(*) from trucks where unit_no = 'FL-ALL1'") == 0


def test_permissions_under_rls(keep_tx, tmp_path):  # noqa: F811
    db = keep_tx
    p = _make_xlsx(
        tmp_path,
        "perm.xlsx",
        trucks=[("FL-PERM", "T24", "Company", 240, "01/01/2026", "", "", "", "", "", "", "", "", "", "", "", "", "", "")],
        drivers=[("FL Perm", "T24", "Company driver", "FL-PERM", "Solo", "01/01/2026", "Percent of load", 33, "01/01/2026", "", "", "", "", "", "")],
    )

    def make_user(tag: str, perms: str) -> int:
        db.c.execute("reset role")
        rid = db.v("insert into roles (org_id, key, name, perms) values (app.org_id(), %s, %s, %s::text[]) returning id", f"fl_{tag}", f"FL {tag}", perms)
        uid = db.v("insert into users (org_id, name, email, role_id) values (app.org_id(), %s, %s, %s) returning id", f"FL {tag}", f"fl_{tag}@x.test", rid)
        db.c.execute("set local role abn_app")
        return uid

    u_view = make_user("view", "{fleet.view,drivers.view,settlements.view}")
    u_nopay = make_user("nopay", "{fleet.view,fleet.create,fleet.edit,drivers.view,drivers.create,drivers.edit,settlements.view}")
    u_ok = make_user("ok", "{fleet.view,fleet.create,fleet.edit,drivers.view,drivers.create,drivers.edit,settlements.view,settlements.edit}")

    try:
        db.c.execute("select set_config('app.user_id', %s, true)", (str(u_view),))
        err1 = run_fleet_list(db.c, p, mode="commit")
        assert "permission" in err1.get("error", "").lower()

        db.c.execute("select set_config('app.user_id', %s, true)", (str(u_nopay),))
        err2 = run_fleet_list(db.c, p, mode="commit")
        assert "permission" in err2.get("error", "").lower()

        db.c.execute("select set_config('app.user_id', %s, true)", (str(u_ok),))
        ok = run_fleet_list(db.c, p, mode="commit")
        assert ok.get("saved") is True, ok
        assert db.v("select count(*) from trucks where unit_no = 'FL-PERM'") == 1
        assert db.v("select count(*) from person_pay_overrides where reason = 'From the fleet list'") == 1
    finally:
        db.c.execute("select set_config('app.user_id', %s, true)", (str(db.owner),))


def test_template_workbook_roundtrip(keep_tx, tmp_path):  # noqa: F811
    db = keep_tx
    data = build_template_bytes(db.c)
    wb = load_workbook(io.BytesIO(data))
    assert wb.sheetnames == ["Trucks", "Drivers", "Trailers"]
    assert [c.value for c in wb["Trucks"][1]] == TRUCK_HEADERS
    assert [c.value for c in wb["Drivers"][1]] == DRIVER_HEADERS
    assert [c.value for c in wb["Trailers"][1]] == TRAILER_HEADERS
    assert len(wb["Trucks"].data_validations.dataValidation) >= 1
    assert len(wb["Drivers"].data_validations.dataValidation) >= 3
    assert len(wb["Trailers"].data_validations.dataValidation) >= 2
    wb.close()

    p = tmp_path / "empty.xlsx"
    p.write_bytes(data)
    res = run_fleet_list(db.c, p, mode="preview")
    assert any("No rows found" in x["message"] for x in res["problems"])
