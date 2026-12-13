"""Run every enabled rule for one month and store new alerts (re-runs never duplicate)."""
from __future__ import annotations

from calendar import monthrange
from datetime import date

from . import b_bank, d_deductions, f1_tank, f2_mpg, f3_frequency, f4_nondiesel, f5_location, f6_card, l1_lumper, m1_unloaded, p1_payouts, r_loads, t1_tolls
from .base import RuleContext, save

# Pay-related rules only use loads/settlements; B1 is limited to driver-pay style transfers.
RUNNERS = {
    "F1": lambda c, p: f1_tank.detect(f1_tank.load(c), p),
    "F2": lambda c, p: f2_mpg.detect(f2_mpg.load(c), p),
    "F3": lambda c, p: f3_frequency.detect(f3_frequency.load(c), p),
    "F4": lambda c, p: f4_nondiesel.detect(f4_nondiesel.load(c), p),
    "F5": lambda c, p: f5_location.detect(f5_location.load(c, p), p),
    "F6": lambda c, p: f6_card.detect(f6_card.load(c), p),
    "L1": lambda c, p: l1_lumper.detect(l1_lumper.load(c, p), p),
    "M1": lambda c, p: m1_unloaded.detect(m1_unloaded.load(c), p),
    "R1": lambda c, p: r_loads.detect_r1(r_loads.load_r1(c, p), p),
    "R2": lambda c, p: r_loads.detect_r2(r_loads.load_r2(c), p),
    "R3": lambda c, p: r_loads.detect_r3(r_loads.load_r3(c), p),
    "R4": lambda c, p: r_loads.detect_r4(r_loads.load_r4(c), p),
    "D1": lambda c, p: d_deductions.detect_d1(d_deductions.load_d1(c), p),
    "D2": lambda c, p: d_deductions.detect_d2(d_deductions.load_d2(c), p),
    "B1": lambda c, p: b_bank.detect_b1([r for r in b_bank.load_out(c) if r["kind"] in (None, "cost")], b_bank.load_known(c), p),
    "B2": lambda c, p: b_bank.detect_b2(b_bank.load_out(c), p),
    "B3": lambda c, p: b_bank.detect_b3(b_bank.load_b3(c, p), p),
    "P1": lambda c, p: p1_payouts.run(c, p),
    "T1": lambda c, p: t1_tolls.detect(t1_tolls.load(c, p), p),
}


def run_rules(conn, month: str) -> dict:
    y, m = int(month[:4]), int(month[5:7])
    ctx = RuleContext(conn, date(y, m, 1), date(y, m, monthrange(y, m)[1]))
    settings = {r["rule_code"]: r for r in conn.execute("select * from alert_rule_settings").fetchall()}
    created, by_rule, skipped = 0, {}, []
    for code, runner in RUNNERS.items():
        s = settings.get(code)
        if not s or not s["enabled"]:
            skipped.append(code)
            continue
        n = 0
        for alert in runner(ctx, s["params"] or {}):
            if save(conn, alert, s["severity"]):
                n += 1
        by_rule[code] = n
        created += n
    conn.commit()
    return {"month": month, "created": created, "by_rule": by_rule, "skipped": skipped}
