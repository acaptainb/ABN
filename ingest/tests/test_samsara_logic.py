"""Samsara rules that do not need a database."""
from datetime import datetime, timedelta, timezone

import pytest

from ingest import samsara
from ingest.samsara import _fault_codes, _history_ok, _severity


def test_base_url_allows_https_and_localhost_only(monkeypatch):
    monkeypatch.delenv("ABN_SAMSARA_URL", raising=False)
    assert samsara.base_url(False) == "https://api.samsara.com"
    assert samsara.base_url(True) is None
    monkeypatch.setenv("ABN_SAMSARA_URL", "http://127.0.0.1:8791")
    assert samsara.base_url(True) == "http://127.0.0.1:8791"
    assert samsara.base_url(False) == "http://127.0.0.1:8791"
    monkeypatch.setenv("ABN_SAMSARA_URL", "https://api.samsara.com")
    assert samsara.base_url(True) is None
    monkeypatch.setenv("ABN_SAMSARA_URL", "http://example.test")
    with pytest.raises(samsara.ApiError):
        samsara.base_url(False)


def test_scrub_removes_the_token():
    token = "samsara_api_test_not_a_real_token"
    assert token not in samsara.scrub(f"failed Bearer {token} at {token}", token)
    assert "Bearer [redacted]" in samsara.scrub(f"Bearer {token}", "")


def test_metres_to_miles():
    assert samsara.metres_to_miles(16093.44) == 10.0
    assert samsara.metres_to_miles(-1) is None
    assert samsara.metres_to_miles("nope") is None


def test_thin_keeps_a_stop_and_the_newest():
    t0 = datetime(2026, 6, 1, tzinfo=timezone.utc)
    points = [{"ts": t0 + timedelta(seconds=5 * i), "speed": 60 if i < 4 else 0} for i in range(7)]
    kept = samsara.thin(points)
    assert kept[-1] is points[-1]
    assert any(p["speed"] >= 5 for p in kept) and any(p["speed"] == 0 for p in kept)
    assert [points.index(p) for p in kept] == [0, 3, 4, 6]      # start, last moving, first stopped, newest


@pytest.mark.parametrize("step", [1, 5, 7, 15, 30])
def test_thin_keeps_the_whole_trail(step):
    t0 = datetime(2026, 6, 1, tzinfo=timezone.utc)
    points = [{"ts": t0 + timedelta(seconds=i), "speed": 60} for i in range(0, 3601, step)]
    kept = samsara.thin(points)
    gaps = [(b["ts"] - a["ts"]).total_seconds() for a, b in zip(kept, kept[1:])]
    assert 115 <= len(kept) <= 135 and max(gaps) <= 30 and kept[0] is points[0] and kept[-1] is points[-1]


def test_impossible_points_are_refused():
    now = datetime(2026, 6, 1, 12, tzinfo=timezone.utc)
    vehicle = {"gps": [
        {"time": "2026-06-01T13:00:00Z", "latitude": 41.0, "longitude": -87.0, "speedMilesPerHour": 55},
        {"time": "2026-06-01T12:00:00Z", "latitude": 99.0, "longitude": -87.0, "speedMilesPerHour": 55},
        {"time": "2026-06-01T12:00:01Z", "latitude": 41.0, "longitude": -87.0, "speedMilesPerHour": 200},
        {"time": "2026-06-01T12:00:02Z", "latitude": 41.2, "longitude": -87.0, "speedMilesPerHour": 55},
        {"time": "2026-06-01T12:00:03Z", "latitude": 41.0, "longitude": -87.0, "speedMilesPerHour": 60},
    ]}
    got = samsara._gps_points(vehicle, now)
    assert [p["ts"] for p in got] == [datetime(2026, 6, 1, 12, 0, 2, tzinfo=timezone.utc)]


def test_matching_rules():
    trucks = [
        {"id": 1, "unit": "101", "vin": "1FUJGLDR1CLBP1101", "plate": "PLT101"},
        {"id": 2, "unit": "102", "vin": "1FUJGLDR1CLBP1102", "plate": "PLT102"},
    ]
    assert samsara.decide_vehicle(None, "other", "1FUJGLDR1CLBP1101", "", trucks, set()) == ("confirmed", 1, "VIN")
    assert samsara.decide_vehicle(None, "102", "ZZZZZZZZZZZZZZZZZ", "", trucks, set()) == ("suggested", 2, "unit number")
    assert samsara.decide_vehicle(None, "nope", "", "PLT-102", trucks, set()) == ("suggested", 2, "plate")
    assert samsara.decide_vehicle(None, "other", "1FUJGLDR1CLBP1101", "", trucks, {1})[0] != "confirmed"
    locked = {"match": "ignored", "match_reason": "chosen by hand"}
    assert samsara.decide_vehicle(locked, "101", "1FUJGLDR1CLBP1101", "", trucks, set()) is None
    assert samsara.decide_driver(None, "T24 Anna", [{"id": 7, "name": "t24 anna"}], set()) == ("suggested", 7, "name")
    assert samsara.decide_driver(None, "T24 Anna", [{"id": 7, "name": "t24 anna"}], set())[0] != "confirmed"
    assert samsara.decide_driver({"match": "confirmed", "match_reason": "chosen by hand"}, "T24 Anna", [{"id": 9, "name": "t24 anna"}], set()) is None


def test_fault_severity_and_history_window():
    reading = {"j1939": {"checkEngineLights": {"stopIsOn": True, "warningIsOn": True, "protectIsOn": False, "emissionsIsOn": False},
                         "diagnosticTroubleCodes": [{"spnId": 3226, "fmiId": 5, "spnDescription": "NOx sensor", "fmiDescription": "Low", "occurrenceCount": 2, "milStatus": 0}]}}
    code = _fault_codes(reading)[0]
    assert code["code"] == "SPN 3226 FMI 5" and code["severity"] == "stop" and "stop" in code["lamps"]
    warn = {"obdii": {"checkEngineLightIsOn": True, "diagnosticTroubleCodes": [{"confirmedDtcs": [{"dtcShortCode": "P0100", "dtcDescription": "MAF"}], "milStatus": True}]}}
    obd = _fault_codes(warn)[0]
    assert obd["code"] == "P0100" and obd["severity"] == "warning" and _severity([]) == "info"
    now = datetime(2026, 6, 10, tzinfo=timezone.utc)
    old = now - timedelta(days=3)
    live = now - timedelta(minutes=1)
    assert _history_ok(old, live, now, None, True)
    assert not _history_ok(now - timedelta(hours=2), live, now, None, False)
    assert not _history_ok(old, old - timedelta(days=1), now, None, False)
    assert not _history_ok(old, None, now, None, True)
