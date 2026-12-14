"""Settlement engine (§8.1, §8.2, §14). Pure functions — the CLI loads data and saves drafts.

Every draft goes to a human review screen; nothing here is final.
"""
from __future__ import annotations

from calendar import monthrange
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal


def rcents(x: Decimal | float | int) -> int:
    return int(Decimal(str(x)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


@dataclass
class Assignment:
    truck_id: int
    seat: str               # solo | team_a | team_b
    percent: Decimal | None # tier percent (overrides applied separately)
    team_model: str         # none | owner_split_50 | driver_independent
    start: date
    end: date | None
    basis: str = "percent"  # percent | per_load | per_mile
    rate_cents: Decimal | None = None   # per_load: cents per load · per_mile: cents per loaded mile
    extra_stop_cents: int = 0           # per stop beyond the first pickup and the delivery


@dataclass
class Load:
    id: int
    truck_id: int
    pu_date: date
    revenue_cents: int
    status: str             # completed | tonu | canceled_paid | canceled_unpaid
    trip_id: str = ""
    origin: str = ""
    dest: str = ""
    load_count_in_trip: int | None = None
    rate_verified: bool = True
    settled_before: bool = False   # already in a non-void settlement for this person
    miles: Decimal | None = None   # loaded miles (per-mile pay)
    on_hold: bool = False          # pod_hold_pay and no verified POD yet
    extra_stops: int = 0           # stops beyond the first pickup and the delivery


@dataclass
class Override:
    percent: Decimal | None
    start: date
    end: date | None
    basis: str = "percent"
    rate_cents: Decimal | None = None


@dataclass
class RecurringCost:
    id: int
    type: str
    amount_cents: int
    frequency: str          # per_period | monthly | annual | one_time
    start: date
    end: date | None
    label: str = ""
    cap_cents: int | None = None   # escrow: stop once this much is held…
    taken_cents: int = 0           # …and this much already is (earlier periods)

    @property
    def due_cents(self) -> int:
        """The usual amount, or only what is still missing to reach the cap."""
        return self.amount_cents if self.cap_cents is None else max(0, min(self.amount_cents, self.cap_cents - self.taken_cents))


@dataclass
class Line:
    type: str               # load | deduction | addition
    label: str
    amount_cents: int
    load_id: int | None = None
    recurring_cost_id: int | None = None
    tier_percent: Decimal | None = None
    pay_cents: int | None = None      # load lines: what this load pays the person
    confirm_state: str | None = None   # deductions from recurring costs need a human tick
    note: str | None = None
    origin: str | None = None          # carryover: what an earlier negative settlement still owes


@dataclass
class Draft:
    person_role: str
    gross_cents: int = 0
    pay_cents: int = 0
    tier_percent: Decimal = Decimal(0)
    lines: list[Line] = field(default_factory=list)
    flags: list[str] = field(default_factory=list)

    @property
    def deductions_cents(self) -> int:
        return sum(l.amount_cents for l in self.lines if l.type == "deduction" and l.confirm_state != "waived")

    @property
    def additions_cents(self) -> int:
        return sum(l.amount_cents for l in self.lines if l.type == "addition")

    team_split: bool = False

    @property
    def net_cents(self) -> int:
        """Same rule as app.recalc_settlement: an owner team splits everything 50/50 except one person's own carryover."""
        if not self.team_split:
            return self.pay_cents + self.additions_cents - self.deductions_cents
        own = sum(l.amount_cents for l in self.lines if l.type == "deduction" and l.origin == "carryover" and l.confirm_state != "waived")
        return rcents(Decimal(self.pay_cents + self.additions_cents - (self.deductions_cents - own)) / 2) - own


def _active(start: date, end: date | None, d: date) -> bool:
    return start <= d and (end is None or d <= end)


def terms_on(d: date, a: Assignment, overrides: list[Override]) -> tuple[str, Decimal] | None:
    """(basis, value) in force on a date: percent, or cents per load / per mile. None when nobody set pay terms."""
    for o in sorted(overrides, key=lambda o: o.start, reverse=True):
        if _active(o.start, o.end, d):
            return (o.basis, Decimal(o.percent if o.basis == "percent" else o.rate_cents))
    value = a.percent if a.basis == "percent" else a.rate_cents
    return None if value is None else (a.basis, Decimal(value))


def percent_on(d: date, a: Assignment, overrides: list[Override]) -> Decimal:
    terms = terms_on(d, a, overrides)
    return terms[1] if terms and terms[0] == "percent" else Decimal(0)


def pay_for(basis: str, value: Decimal, l: Load) -> int:
    if basis == "percent":
        return rcents(Decimal(l.revenue_cents) * value / 100)
    if basis == "per_load":
        return rcents(value)
    return rcents(Decimal(l.miles or 0) * value)


def load_counts(l: Load, tonu_enabled: bool) -> tuple[bool, str | None]:
    """§8.3 — returns (include?, flag)."""
    if l.settled_before:
        return False, f"Trip {l.trip_id} already paid in an earlier settlement — excluded"
    if l.status == "canceled_unpaid" or (l.status.startswith("canceled") and l.revenue_cents == 0):
        return False, None
    if l.status == "tonu" and not tonu_enabled:
        return False, f"Trip {l.trip_id} is a TONU, which only pays for the Relay company — excluded"
    if l.on_hold:
        return False, f"Hold: Missing POD — trip {l.trip_id} (${l.revenue_cents / 100:,.2f}) is paid on the next settlement after its POD is verified"
    flag = None
    if (l.load_count_in_trip or 1) > 1 and not l.rate_verified:
        flag = f"Trip {l.trip_id} is a multi-load trip whose rate isn't verified against the invoice"
    return True, flag


def due_in_period(c: RecurringCost, start: date, end: date) -> bool:
    if c.start > end or (c.end is not None and c.end < start):
        return False
    if c.frequency == "per_period":
        return True
    if c.frequency == "one_time":
        return start <= c.start <= end
    # monthly / annual: due on the same day-of-month (and month) as the start date
    d = start
    while d <= end:
        last_day = monthrange(d.year, d.month)[1]
        if d >= c.start and d.day == min(c.start.day, last_day):
            if c.frequency == "monthly" or d.month == c.start.month:
                return True
        d += timedelta(days=1)
    return False


def build(*, role: str, period_start: date, period_end: date, tonu_enabled: bool,
          assignments: list[Assignment], loads: list[Load], overrides: list[Override] = (),
          recurring: list[RecurringCost] = (), fuel_total_cents: int | None = None, fuel_source: str = "",
          previous_recurring_ids: set[int] = frozenset(), carryover_cents: int = 0) -> Draft:
    d = Draft(person_role=role)
    team_model = "none"
    pcts: list[Decimal] = []
    for l in sorted(loads, key=lambda x: (x.pu_date, x.id)):
        a = next((a for a in assignments if a.truck_id == l.truck_id and _active(a.start, a.end, l.pu_date)), None)
        if a is None:
            continue  # this person wasn't on that truck that day
        ok, flag = load_counts(l, tonu_enabled)
        if flag:
            d.flags.append(flag)
        if not ok:
            continue
        terms = terms_on(l.pu_date, a, list(overrides))
        if terms is None:
            d.flags.append(f"Trip {l.trip_id} isn't included: this person has no pay terms for {l.pu_date:%b %d} — set a tier or an override, then draft again")
            continue
        basis, value = terms
        if l.pu_date < period_start:
            d.flags.append(f"Trip {l.trip_id} from {l.pu_date:%b %d} was on hold and is paid now that its POD is verified")
        pct = value if basis == "percent" else None
        team_model = a.team_model if a.seat != "solo" else team_model
        pcts.append((basis, value))
        if basis == "per_mile" and not l.miles:
            d.flags.append(f"Trip {l.trip_id} has no loaded miles, so per-mile pay is $0 — add miles to the load")
        label = f"{l.origin} → {l.dest}".strip(" →") or f"Trip {l.trip_id}"
        if l.status == "tonu":
            label += " (canceled — paid, TONU)"
        elif l.status == "canceled_paid":
            label += " (canceled — paid)"
        d.lines.append(Line("load", label, l.revenue_cents, load_id=l.id, tier_percent=pct, pay_cents=pay_for(basis, value, l),
                            note=None if basis == "percent" else (f"${value / 100:,.2f} per load" if basis == "per_load" else f"{value:g}¢ per mile × {l.miles or 0} mi")))
        if a.extra_stop_cents and l.extra_stops > 0 and l.status not in ("tonu", "canceled_paid"):
            d.lines.append(Line("addition", f"Extra stops · {label}", a.extra_stop_cents * l.extra_stops, load_id=l.id,
                                note=f"{l.extra_stops} × ${a.extra_stop_cents / 100:,.2f}"))
        d.gross_cents += l.revenue_cents
        d.pay_cents += 0  # computed below per line so mid-period tier changes split cleanly

    # Pay: each load at its own tier (mid-period tier change splits by date)
    d.pay_cents = sum(l.pay_cents or 0 for l in d.lines if l.type == "load")
    pct_values = [v for b, v in pcts if b == "percent"]
    d.tier_percent = max(pct_values) if pct_values else (Decimal(assignments[0].percent or 0) if assignments else Decimal(0))
    if len(set(pcts)) > 1:
        d.flags.append("Pay tier changed during this period; loads are paid at the tier in effect on their pickup date")

    # Deductions: owners only (§8.2) — insurance, IFTA/ELD, fuel, trailer rent, truck payment…
    if role == "owner":
        for c in recurring:
            if due_in_period(c, period_start, period_end) and c.due_cents:
                held = None if c.cap_cents is None else f"Escrow held for you: ${(c.taken_cents + c.due_cents) / 100:,.2f} of ${c.cap_cents / 100:,.2f}"
                d.lines.append(Line("deduction", c.label or c.type.replace("_", " ").title(), c.due_cents,
                                    recurring_cost_id=c.id, confirm_state="pending", note=held))
        full = {c.id for c in recurring if not c.due_cents}      # escrow that reached its cap stops on purpose
        missing = previous_recurring_ids - full - {l.recurring_cost_id for l in d.lines if l.recurring_cost_id}
        for cid in missing:
            c = next((c for c in recurring if c.id == cid), None)
            if c is not None:
                d.lines.append(Line("deduction", (c.label or c.type) + " (was on last settlement)", c.due_cents,
                                    recurring_cost_id=c.id, confirm_state="pending", note="D1: confirm or waive with a reason"))
            d.flags.append("D1: a recurring deduction from last period isn't due this period — confirm or waive it")
        if fuel_total_cents:
            d.lines.append(Line("deduction", "Fuel", fuel_total_cents, confirm_state="pending", note=fuel_source))

    if carryover_cents > 0:
        d.lines.append(Line("deduction", "Carried over from an earlier negative settlement", carryover_cents, confirm_state="confirmed", origin="carryover"))

    # Owner team: one combined net, split 50/50; uneven cents → both get the same rounded amount (§8.1)
    if role == "owner" and team_model == "owner_split_50":
        d.team_split = True
        d.flags.append("Owner team: net is the team's combined net split 50/50")
    return d
