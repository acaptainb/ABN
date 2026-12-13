"""Escrow caps, carryover, POD holds, payouts in the bank (P1) and deposit matching — no database."""
import random
import time
from datetime import date, timedelta
from decimal import Decimal

from ingest.matching import propose, subsets_near
from ingest.rules import p1_payouts
from ingest.settlements.engine import Assignment, Load, RecurringCost, build

P0, P1 = date(2026, 11, 2), date(2026, 11, 8)


def run(loads=None, role="owner", model="none", seat="solo", pct=88, **kw):
    loads = loads if loads is not None else [Load(1, 1, P0, 100_000, "completed", trip_id="T1")]
    a = Assignment(1, seat, None if pct is None else Decimal(pct), model, date(2026, 1, 1), None)
    return build(role=role, period_start=P0, period_end=P1, tonu_enabled=False, assignments=[a], loads=loads, **kw)


def escrow(taken, cap=100_000):
    return RecurringCost(7, "other", 25_000, "per_period", date(2026, 1, 1), None, "Escrow", cap, taken)


def test_escrow_stops_at_its_cap():
    amounts = lambda d: [l.amount_cents for l in d.lines if l.type == "deduction"]  # noqa: E731
    assert amounts(run(recurring=[escrow(0)])) == [25_000]
    last = run(recurring=[escrow(90_000)])
    assert amounts(last) == [10_000] and "$1,000.00 of $1,000.00" in last.lines[-1].note
    full = run(recurring=[escrow(100_000)], previous_recurring_ids={7})
    assert amounts(full) == [] and not any(f.startswith("D1") for f in full.flags)


def test_carryover_is_collected_and_can_stay_negative():
    d = run(carryover_cents=30_000)
    assert d.net_cents == 88_000 - 30_000 and d.lines[-1].origin == "carryover" and d.lines[-1].confirm_state == "confirmed"
    assert run(carryover_cents=100_000).net_cents == -12_000


def test_team_shares_costs_but_not_one_persons_carryover():
    rent = RecurringCost(1, "trailer_rent", 20_000, "per_period", date(2026, 1, 1), None)
    kw = dict(model="owner_split_50", seat="team_a", recurring=[rent])
    assert run(**kw).net_cents == 34_000                              # (88 − 20) / 2
    assert run(carryover_cents=10_000, **kw).net_cents == 24_000      # …− 10, not − 5


def test_missing_pod_holds_pay():
    d = run([Load(1, 1, P0, 100_000, "completed", trip_id="T1", on_hold=True), Load(2, 1, P0, 50_000, "completed", trip_id="T2")])
    assert d.gross_cents == 50_000 and any(f.startswith("Hold: Missing POD") and "T1" in f for f in d.flags)
    released = run([Load(1, 1, P0 - timedelta(days=9), 100_000, "completed", trip_id="T1")])
    assert released.gross_cents == 100_000 and any("was on hold" in f for f in released.flags)


def test_no_pay_terms_is_flagged_not_paid_zero_silently():
    d = run(pct=None, role="driver")
    assert d.gross_cents == 0 and any("no pay terms" in f for f in d.flags)


def paid(i, cents=50_000, on=date(2026, 11, 10), who="Anna Smith"):
    return dict(id=i, person=who, person_id=i, truck_id=1, entity_id=1, net_cents=cents, paid_on=on, paid_method="Zelle")


def bank(key, cents, on, text="ZELLE"):
    return dict(key=key, posted_date=on, amount_cents=-cents, text=text)


COVER = [bank("a", 1, date(2026, 10, 1)), bank("z", 1, date(2026, 12, 1))]


def test_p1():
    d = lambda p, b: [a.evidence["settlement_id"] for a in p1_payouts.detect(p, COVER + b, {})]  # noqa: E731
    assert d([paid(1)], [bank("b", 50_000, date(2026, 11, 12))]) == []
    assert d([paid(1)], [bank("b", 50_000, date(2026, 11, 25))]) == [1]                      # too late to be this payout
    assert d([paid(1), paid(2, who="Bob Jones")], [bank("b", 50_000, date(2026, 11, 10), "ZELLE BOB JONES")]) == [1]   # one payment, one settlement
    assert p1_payouts.detect([paid(1)], [bank("b", 1, date(2026, 11, 9))], {}) == []          # statements don't cover the window yet


def inv(i, cents, customer=1, name="Summit Logistics LLC", issued=date(2026, 11, 1)):
    return dict(invoice_id=i, invoice_number=f"INV{i}", customer_id=customer, customer=name, issue_date=issued, balance_cents=cents)


def deposit(cents, text="ACH SUMMIT LOGISTICS"):
    return dict(amount_cents=cents, posted_date=date(2026, 11, 20), text=text)


def test_deposit_matches_several_invoices_minus_a_fee():
    best = propose(deposit(395_000), [inv(1, 150_000), inv(2, 247_500), inv(3, 999_900)])[0]
    assert [i["invoice_id"] for i in best["invoices"]] == [1, 2]
    assert best["difference_cents"] == -2_500 and best["confidence"] == "high"


def test_deposit_outside_tolerance_or_dates_is_not_matched():
    assert propose(deposit(390_000), [inv(1, 150_000), inv(2, 247_500)]) == []
    assert propose(deposit(150_000), [inv(1, 150_000, issued=date(2026, 8, 1))]) == []
    assert propose(deposit(300_000), [inv(1, 150_000), inv(2, 150_000, customer=2, name="Prairie")]) == []      # never mixes customers


def test_chance_matches_are_not_called_sure():
    rnd = random.Random(4)
    invoices = [inv(i, rnd.randrange(80_000, 400_000)) for i in range(20)]
    target = sum(i["balance_cents"] for i in invoices[:9]) - 1_234
    t0 = time.monotonic()
    best = propose(deposit(target, text="MOBILE DEPOSIT"), invoices)
    assert time.monotonic() - t0 < 3
    assert best and best[0]["confidence"] == "low" and best[0]["other_matches"] > 100


def test_subset_search_agrees_with_trying_everything():
    rnd = random.Random(1)
    for _ in range(20):
        xs = [rnd.randrange(1, 20_000) for _ in range(rnd.randrange(1, 10))]
        target = rnd.randrange(1, 60_000)
        brute = sum(1 for m in range(1, 1 << len(xs)) if abs(sum(x for i, x in enumerate(xs) if m >> i & 1) - target) <= 3000)
        assert subsets_near(xs, target)[1] == brute
