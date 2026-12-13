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
