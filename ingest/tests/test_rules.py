"""Each rule fires on its positive fixture and stays quiet on its negative one."""
from datetime import date, datetime, timedelta, timezone

from ingest.rules import b_bank, d_deductions, f1_tank, f2_mpg, f3_frequency, f4_nondiesel, f5_location, f6_card, m1_unloaded

T0 = datetime(2026, 11, 3, 8, tzinfo=timezone.utc)


def fill(i, gal=100, tank=150, ts=T0, product="diesel", truck=1):
    return dict(id=i, ts=ts, product=product, gallons=gal, tractor_gal=gal if product == "diesel" else None, tank=tank, amount_cents=gal * 400, merchant="Stop", card_last4="1234",
                truck_id=truck, person_id=None, provider="TCS", lost_on=None)


def test_f1():
    assert len(f1_tank.detect([fill(1, 200)], {})) == 1
    assert f1_tank.detect([fill(1, 150)], {}) == []
    assert f1_tank.detect([fill(1, 200) | {"tractor_gal": 150}], {}) == []          # the other 50 went into the reefer


def test_f2():
    rows = [dict(truck_id=1, month=date(2026, m, 1), mpg=mpg, diesel_gallons=1000, eld_miles=6500, avg_ppg_cents=400) for m, mpg in ((8, 6.5), (9, 6.6), (10, 6.4), (11, 5.0))]
    assert len(f2_mpg.detect(rows, {"mpg_drop_pct": 15})) == 1
    rows[-1]["mpg"] = 6.3
    assert f2_mpg.detect(rows, {"mpg_drop_pct": 15}) == []


def test_f3():
    close = [fill(1), fill(2, ts=T0 + timedelta(hours=1))]
    assert len(f3_frequency.detect(close, {})) == 1
    spread = [fill(1), fill(2, ts=T0 + timedelta(hours=10))]
    assert f3_frequency.detect(spread, {}) == []
    three = [fill(1), fill(2, ts=T0 + timedelta(hours=8)), fill(3, ts=T0 + timedelta(hours=16))]
    assert len(f3_frequency.detect(three, {})) == 1


def test_f4():
    assert len(f4_nondiesel.detect([fill(1, product="cash_advance")], {})) == 1
    assert f4_nondiesel.detect([fill(1), fill(2, product="def")], {}) == []


def test_f5():
    p = dict(id=1, ts=T0, lat=41.88, lon=-87.63, g_ts=T0, g_lat=41.88, g_lon=-87.63, amount_cents=1, merchant="x", truck_id=1, person_id=None)
    assert f5_location.detect([p], {}) == []
    assert len(f5_location.detect([{**p, "g_lat": 42.5}], {})) == 1   # ~43 mi north


def test_f6():
    lost = fill(1) | {"lost_on": date(2026, 11, 1)}
    assert len(f6_card.detect([lost], {})) == 1
    assert len(f6_card.detect([fill(1, truck=None)], {})) == 1
    assert f6_card.detect([fill(1)], {}) == []


def test_m1():
    assert len(m1_unloaded.detect([dict(truck_id=1, month=date(2026, 11, 1), eld_miles=12000, loaded_miles=8000)], {})) == 1
    assert m1_unloaded.detect([dict(truck_id=1, month=date(2026, 11, 1), eld_miles=12000, loaded_miles=11000)], {}) == []


def test_d2():
    r = dict(truck_id=1, unit_no="080", month=date(2026, 11, 1), paid_chargeable_cents=500_000, fuel_cents=300_000,
             expected_recurring_cents=200_000, recovered_cents=500_000)
    assert d_deductions.detect_d2([r], {}) == []
    assert len(d_deductions.detect_d2([{**r, "recovered_cents": 300_000}], {})) == 1


def test_b1_b2():
    tx = dict(id=1, account_id=1, posted_date=date(2026, 11, 2), description="ZELLE TO JOHN SMITH", payee=None, amount_cents=-50_000, entity_id=1)
    assert len(b_bank.detect_b1([tx], ["Jane Doe"], {})) == 1
    assert b_bank.detect_b1([tx], ["John Smith"], {}) == []
    twice = [tx, {**tx, "id": 2, "posted_date": date(2026, 11, 4)}]
    assert len(b_bank.detect_b2(twice, {})) == 1
    assert b_bank.detect_b2([tx, {**tx, "id": 2, "posted_date": date(2026, 11, 20)}], {}) == []


def m(minutes):
    return T0 + timedelta(minutes=minutes)


def test_one_stop_with_several_sales():
    """A pump limit: 90 + 50 gallons ten minutes apart fit in the tank. 100 + 100 don't, though each sale alone would."""
    ok = [fill(1, 90), fill(2, 50, ts=m(10))]
    assert f1_tank.detect(ok, {}) == [] and f3_frequency.detect(ok, {}) == []
    split = f1_tank.detect([fill(1, 100), fill(2, 100, ts=m(10))], {})
    assert len(split) == 1 and "2 sales" in split[0].title and split[0].evidence["fuel_tx_ids"] == [1, 2]
    elsewhere = [fill(1, 100), fill(2, 100, ts=m(10)) | {"merchant": "Other"}]
    assert f1_tank.detect(elsewhere, {}) == [] and len(f3_frequency.detect(elsewhere, {})) == 1


def test_fills_without_a_time():
    midnight = datetime(2026, 11, 3, 6, tzinfo=timezone.utc)               # 00:00 company time: the file had only a date
    two = [fill(1, ts=midnight), fill(2, ts=midnight)]
    assert f3_frequency.detect(two, {}) == [] and f1_tank.detect(two, {}) == []
    assert len(f3_frequency.detect([*two, fill(3, ts=midnight)], {})) == 1
    assert f3_frequency.detect([fill(1, ts=midnight), fill(2, ts=midnight + timedelta(days=1)), fill(3, ts=midnight + timedelta(days=1))], {}) == []


def test_f4_leaves_out_fees_and_discounts():
    def other(cents):
        return [fill(1, product="other") | {"amount_cents": cents}]
    assert f4_nondiesel.detect(other(250), {}) == f4_nondiesel.detect(other(-900), {}) == [] and len(f4_nondiesel.detect(other(8000), {})) == 1


def test_f6_one_alert_per_unlinked_card():
    rows = [fill(i, truck=None, ts=T0 + timedelta(days=i)) for i in range(1, 9)]
    got = f6_card.detect(rows, {})
    assert len(got) == 1 and "used 8 times" in got[0].title and got[0].amount_cents == 8 * 40_000


def pay(i, text, day=2, cents=-280_000, **kw):
    return dict(id=i, account_id=1, posted_date=date(2026, 11, day), description=text, payee=None, amount_cents=cents, entity_id=1, truck_id=None) | kw


def test_b1_groups_and_remembers():
    rows = [pay(1, "ACME FINANCE #2"), pay(2, "ACME FINANCE #4"), pay(3, "ACME FINANCE #6", day=9)]
    got = b_bank.detect_b1(rows, [], {})
    assert len(got) == 1 and "3 payments" in got[0].title and got[0].amount_cents == -840_000
    assert b_bank.detect_b1(rows, [], {}, {b_bank.payee_key(rows[0])}) == []      # a bill that was already there last month


def test_b2_two_bills_are_not_a_double_payment():
    assert b_bank.detect_b2([pay(1, "ACME FINANCE #2"), pay(2, "ACME FINANCE #4")], {}) == []
    assert b_bank.detect_b2([pay(1, "ACME FINANCE", truck_id=1), pay(2, "ACME FINANCE", truck_id=2)], {}) == []
    assert len(b_bank.detect_b2([pay(1, "ACME FINANCE #2"), pay(2, "ACME FINANCE #2", day=3)], {})) == 1
    assert len(b_bank.detect_b2([pay(1, "Zelle to John Smith Ref #9981"), pay(2, "Zelle to John Smith Ref #9982", day=4)], {})) == 1     # new reference number, same person
    four = b_bank.detect_b2([pay(i, "Zelle to John Smith", day=i) for i in range(1, 5)], {})
    assert len(four) == 1 and "4 times" in four[0].title and four[0].amount_cents == -840_000


def test_b3_one_per_account_and_month():
    rows = [pay(i, f"DEPOSIT {i}", day=i, cents=200_000) for i in range(1, 20)]
    got = b_bank.detect_b3(rows, {})
    assert len(got) == 1 and "19 lines" in got[0].title
