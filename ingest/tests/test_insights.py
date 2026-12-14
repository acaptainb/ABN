"""Phase 5 detectors — pure functions, no database."""
from datetime import date, datetime, timedelta

from ingest.insights import break_even, broker_drift, card_clusters, expense_spikes, idle_trucks, lane_floor, losing, mpg_drift, off_hours_fuel, repairs, truck_cost_high


def weeks(mpgs, truck=1):
    return [{"truck_id": truck, "unit_no": "101", "week": date(2026, 9, 7) + timedelta(weeks=i), "miles": 2000.0, "gallons": 2000.0 / m, "ppg_cents": 380}
            for i, m in enumerate(mpgs)]


def test_mpg_drift_flags_a_real_drop_only():
    steady = [6.9, 7.1, 7.0, 6.95, 7.05, 7.0, 7.1]
    assert mpg_drift(weeks(steady + [7.0])) == []
    out = mpg_drift(weeks(steady + [5.6]))
    assert len(out) == 1 and out[0]["kind"] == "mpg_drift" and out[0]["amount_cents"] > 0


def test_mpg_needs_enough_history():
    assert mpg_drift(weeks([7, 7, 5])) == []


def fill(i, minute, truck, far=None, merchant="Pilot", city="Joliet"):
    return {"id": i, "ts": datetime(2026, 12, 1, 10, minute), "merchant": merchant, "city": city, "state": "IL", "truck_id": truck,
            "unit_no": str(100 + truck), "card_last4": f"{truck:04d}", "gallons": 100, "amount_cents": 38000, "far_miles": far}


def test_card_cluster_and_gps_proof():
    assert card_clusters([fill(1, 0, 1), fill(2, 50, 2)]) == []                       # 50 min apart
    assert card_clusters([fill(1, 0, 1), fill(2, 5, 1)]) == []                         # same truck
    out = card_clusters([fill(1, 0, 1), fill(2, 9, 2, far=140)])
    assert len(out) == 1 and out[0]["severity"] == "high"


def test_off_hours_only_without_a_load():
    sat = datetime(2026, 12, 5, 14, 0)
    base = {"id": 1, "truck_id": 1, "unit_no": "101", "merchant": "TA", "city": "X", "state": "IL", "amount_cents": 1000, "gallons": 3}
    assert off_hours_fuel([{**base, "local_ts": sat, "on_load": True}]) == []
    assert len(off_hours_fuel([{**base, "local_ts": sat, "on_load": False}])) == 1


def test_expense_spike():
    rows = [{"category_id": 1, "category": "Repairs", "month": date(2026, m, 1), "cents": c}
            for m, c in [(6, 300000), (7, 320000), (8, 310000), (9, 290000), (10, 305000), (11, 900000)]]
    assert len(expense_spikes(rows)) == 1
    assert expense_spikes(rows[:-1]) == []


def test_truck_cost_high_and_idle():
    rows = [{"truck_id": i, "unit_no": str(i), "miles": 10000, "cost_cents": c} for i, c in [(1, 1500000), (2, 1600000), (3, 1550000), (4, 2600000)]]
    assert [x["truck_id"] for x in truck_cost_high(rows)] == [4]
    assert len(idle_trucks([{"truck_id": 1, "unit_no": "1", "utilization_pct": 40, "busy_days": 12, "status": "available"},
                            {"truck_id": 2, "unit_no": "2", "utilization_pct": 40, "busy_days": 12, "status": "maintenance"}])) == 1


def test_repeat_repair():
    d = date.today()
    rows = [{"id": 1, "truck_id": 7, "unit_no": "107", "kind": "brakes", "title": "Brake chamber", "opened_on": d - timedelta(days=60), "cost_cents": 90000},
            {"id": 2, "truck_id": 7, "unit_no": "107", "kind": "brakes", "title": "Brake chamber again", "opened_on": d - timedelta(days=5), "cost_cents": 95000}]
    kinds = [x["kind"] for x in repairs(rows)]
    assert "repeat_repair" in kinds and "repair_cost_rising" in kinds


def test_three_trucks_at_one_station_is_one_finding():
    out = card_clusters([fill(1, 0, 1), fill(2, 5, 2), fill(3, 9, 3)])
    assert len(out) == 1 and out[0]["title"].startswith("3 trucks")


def test_losing_loads_links_and_keys():
    rows = [{"load_id": i, "load_number": f"L{i}", "lane": lane, "unit_no": "101", "truck_id": 1, "profit_cents": -10000, "revenue_status": "final"}
            for i, lane in enumerate(["IL→TX"] * 3 + ["IL→?"] * 3)]
    out = losing(rows)
    assert [x["link"] for x in out] == ["/reports?r=loads", "/reports?r=lanes"]   # an unknown state is no lane
    assert out[0]["key"] == f"losing:{date.today():%Y-%m}"                         # same finding all month, so a dismissal holds


def paid(days, recent, cid=1):
    return [{"customer_id": cid, "name": "Test Broker", "terms": 30, "days_to_pay": d, "recent": recent} for d in days]


def test_broker_paying_later():
    assert broker_drift(paid([28, 30, 31], False) + paid([29, 31, 33], True), []) == []
    out = broker_drift(paid([28, 30, 31], False) + paid([44, 45, 47], True), [])
    assert "now pays in 45 days (was 30" in out[0]["title"] and out[0]["severity"] == "warn"
    assert broker_drift(paid([28, 30, 31], False) + paid([29, 30, 120], True), []) == []      # one stuck invoice isn't a trend
    assert broker_drift(paid([10, 10, 10], False) + paid([20, 20, 20], True), []) == []        # slower, but still within terms
    assert broker_drift(paid([28], False) + paid([60, 60, 60], True), []) == []                # not enough history


def test_broker_paying_short():
    row = {"customer_id": 1, "name": "Test Broker", "short_cents": 15000}
    assert broker_drift([], [{**row, "loads": 1}]) == []
    assert broker_drift([], [{**row, "loads": 2}])[0]["amount_cents"] == 15000


def test_break_even_includes_driver_pay():
    # $1.00 a mile of truck costs and a driver on 30%: the load must pay 1.00 / 0.70
    b = break_even(1_000_000, 600_000, 2_000_000, 10_000, 12_500)
    assert round(b["loaded"], 2) == 142.86 and round(b["total"], 2) == 114.29
    assert break_even(1_000_000, 600_000, 2_000_000, 3_000, 3_000) is None and break_even(None, None, None, None, None) is None


def test_lane_below_break_even():
    lane = {"lane": "IL→TX", "loads": 4, "revenue_cents": 720_000, "miles": 4000}              # $1.80 a mile
    out = lane_floor([lane], 200.0)
    assert out[0]["amount_cents"] == 80_000 and "$1.80/mile" in out[0]["title"] and "$2.00" in out[0]["title"]
    assert lane_floor([lane], 180.0) == [] and lane_floor([{**lane, "loads": 2}], 200.0) == [] and lane_floor([lane], None) == []


def test_fuel_files_without_times_say_nothing_about_hours():
    from datetime import datetime, timezone

    from ingest.insights import card_clusters, off_hours_fuel
    midnight = datetime(2026, 11, 3, 6, tzinfo=timezone.utc)          # 00:00 company time
    fills = [dict(id=i, ts=midnight, merchant="TA", city="Joliet", state="IL", truck_id=i, unit_no=str(i), card_last4="1", gallons=100, amount_cents=1, far_miles=None) for i in (1, 2)]
    assert card_clusters(fills) == []
    fill = dict(id=1, local_ts=datetime(2026, 11, 3), truck_id=1, unit_no="1", merchant="TA", city="Joliet", state="IL", amount_cents=1, gallons=100, on_load=False)
    assert off_hours_fuel([fill]) == [] and len(off_hours_fuel([{**fill, "local_ts": datetime(2026, 11, 3, 1, 30)}])) == 1
