"""One test per pay rule in §8 (synthetic data only)."""
from datetime import date
from decimal import Decimal

from ingest.settlements.engine import Assignment, Load, Override, RecurringCost, build, due_in_period, rcents

P0, P1 = date(2026, 11, 2), date(2026, 11, 8)


def L(i, rev, d=date(2026, 11, 3), truck=1, status="completed", **kw):
    return Load(i, truck, d, rev, status, trip_id=f"T{i}", **kw)


def solo(pct, model="none", truck=1, start=date(2026, 1, 1), end=None, seat="solo"):
    return Assignment(truck, seat, Decimal(pct), model, start, end)


def test_owner_solo_88():
    d = build(role="owner", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(88)], loads=[L(1, 100_000)])
    assert d.gross_cents == 100_000 and d.pay_cents == 88_000 and d.net_cents == 88_000


def test_extra_stops_pay_past_pickup_and_delivery():
    a = solo(30)
    a.extra_stop_cents = 2500
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[a], loads=[L(1, 100_000, extra_stops=2)])
    extra = [x for x in d.lines if x.type == "addition"]
    assert d.pay_cents == 30_000 and len(extra) == 1 and extra[0].amount_cents == 5_000 and d.net_cents == 35_000
    none = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[a], loads=[L(2, 100_000)])
    assert not any(x.type == "addition" for x in none.lines)
    off = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[a], loads=[L(3, 100_000, status="canceled_paid", extra_stops=2)])
    assert off.pay_cents == 30_000 and not any(x.type == "addition" for x in off.lines)   # never ran: no stops made


def test_company_driver_solo_30():
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(30)], loads=[L(1, 250_050)])
    assert d.pay_cents == 75_015


def test_driver_team_each_gets_20_of_combined_gross():
    a = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False,
              assignments=[solo(20, "driver_independent", seat="team_a")], loads=[L(1, 300_000), L(2, 200_000)])
    b = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False,
              assignments=[solo(20, "driver_independent", seat="team_b")], loads=[L(1, 300_000), L(2, 200_000)])
    assert a.pay_cents == b.pay_cents == 100_000


def test_owner_team_split_50_with_uneven_cents():
    cost = RecurringCost(9, "insurance", 33_333, "per_period", date(2026, 1, 1), None, "Insurance")
    kw = dict(role="owner", period_start=P0, period_end=P1, tonu_enabled=False, loads=[L(1, 100_001)], recurring=[cost])
    a = build(assignments=[solo(88, "owner_split_50", seat="team_a")], **kw)
    b = build(assignments=[solo(88, "owner_split_50", seat="team_b")], **kw)
    team_net = rcents(Decimal(100_001) * Decimal("0.88")) - 33_333
    assert a.net_cents == b.net_cents == rcents(Decimal(team_net) / 2)


def test_mid_period_tier_change_splits_by_date():
    asg = [solo(20, "driver_independent", start=date(2026, 1, 1), end=date(2026, 11, 4), seat="team_a"),
           solo(30, "none", start=date(2026, 11, 5))]
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=asg,
              loads=[L(1, 100_000, date(2026, 11, 3)), L(2, 100_000, date(2026, 11, 6))])
    assert d.pay_cents == 20_000 + 30_000
    assert any("tier changed" in f.lower() for f in d.flags)


def test_override_beats_tier():
    d = build(role="owner", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(88)],
              overrides=[Override(Decimal(90), date(2026, 10, 1), None)], loads=[L(1, 100_000)])
    assert d.pay_cents == 90_000


def test_tonu_only_pays_when_enabled():
    loads = [L(1, 50_000, status="tonu"), L(2, 100_000)]
    on = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=True, assignments=[solo(30)], loads=loads)
    off = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(30)], loads=loads)
    assert on.gross_cents == 150_000 and off.gross_cents == 100_000
    assert any("TONU" in l.label for l in on.lines)


def test_canceled_loads():
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(30)],
              loads=[L(1, 0, status="canceled_unpaid"), L(2, 40_000, status="canceled_paid")])
    assert d.gross_cents == 40_000 and "canceled — paid" in d.lines[0].label


def test_already_paid_load_excluded_and_flagged():
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(30)],
              loads=[L(1, 100_000, settled_before=True)])
    assert d.gross_cents == 0 and d.flags


def test_unverified_multiload_flagged():
    d = build(role="owner", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(88)],
              loads=[L(1, 100_000, load_count_in_trip=3, rate_verified=False)])
    assert any("multi-load" in f for f in d.flags)


def test_drivers_get_no_owner_deductions():
    cost = RecurringCost(1, "insurance", 50_000, "per_period", date(2026, 1, 1), None)
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(30)],
              loads=[L(1, 100_000)], recurring=[cost], fuel_total_cents=99_999)
    assert d.deductions_cents == 0


def test_owner_deductions_pending_confirmation():
    cost = RecurringCost(1, "trailer_rent", 30_000, "per_period", date(2026, 1, 1), None)
    d = build(role="owner", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(88)],
              loads=[L(1, 100_000)], recurring=[cost], fuel_total_cents=40_000)
    assert d.deductions_cents == 70_000 and all(l.confirm_state == "pending" for l in d.lines if l.type == "deduction")


def test_one_time_items_never_carry_forward():
    c = RecurringCost(1, "permit", 10_000, "one_time", date(2026, 10, 20), None)
    assert not due_in_period(c, P0, P1)
    assert due_in_period(c, date(2026, 10, 19), date(2026, 10, 25))


def test_d1_missing_recurring_deduction_is_flagged():
    monthly = RecurringCost(5, "truck_payment", 200_000, "monthly", date(2026, 1, 15), None)
    d = build(role="owner", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[solo(88)],
              loads=[L(1, 100_000)], recurring=[monthly], previous_recurring_ids={5})
    assert any(f.startswith("D1") for f in d.flags)
    assert any(l.recurring_cost_id == 5 and l.confirm_state == "pending" for l in d.lines)


def test_person_not_on_truck_that_day_gets_nothing():
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False,
              assignments=[solo(30, start=date(2026, 11, 5))], loads=[L(1, 100_000, date(2026, 11, 3))])
    assert d.gross_cents == 0


def test_per_load_pay():
    a = Assignment(1, "solo", None, "none", date(2026, 1, 1), None, "per_load", Decimal(40000))
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[a], loads=[L(1, 300_000), L(2, 100_000)])
    assert d.pay_cents == 80_000 and d.gross_cents == 400_000


def test_per_mile_pay_and_missing_miles_flag():
    a = Assignment(1, "solo", None, "none", date(2026, 1, 1), None, "per_mile", Decimal("65"))
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[a],
              loads=[L(1, 300_000, miles=Decimal(1000)), L(2, 100_000)])
    assert d.pay_cents == 65_000
    assert any("no loaded miles" in f for f in d.flags)


def test_override_can_switch_basis():
    a = Assignment(1, "solo", Decimal(30), "none", date(2026, 1, 1), None)
    o = Override(None, date(2026, 11, 1), None, "per_mile", Decimal("70"))
    d = build(role="driver", period_start=P0, period_end=P1, tonu_enabled=False, assignments=[a], overrides=[o],
              loads=[L(1, 300_000, miles=Decimal(500))])
    assert d.pay_cents == 35_000
