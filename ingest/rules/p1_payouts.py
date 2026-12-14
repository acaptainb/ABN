"""P1 — a settlement marked paid, but no bank payment of that amount went out around that day."""
from datetime import timedelta

from .base import Alert, RuleContext

CODE = "P1"


def _names(person: str, text: str) -> bool:
    words = [w for w in person.lower().split() if len(w) > 2]
    return bool(words) and all(w in text.lower() for w in words)


def detect(paid: list[dict], bank: list[dict], params: dict) -> list[Alert]:
    """paid: id, person, person_id, truck_id, entity_id, net_cents, paid_on, paid_method. bank: key, posted_date, amount_cents (<0), text.

    Each bank payment answers for one settlement only. A payment that names the person is preferred, then the closest date.
    """
    window = timedelta(days=int(params.get("window_days", 7)))
    if not bank:
        return []
    first, last = min(b["posted_date"] for b in bank), max(b["posted_date"] for b in bank)
    pairs = sorted((not _names(s["person"], b["text"]), abs(b["posted_date"] - s["paid_on"]), s["id"], b["key"])
                   for s in paid for b in bank if b["amount_cents"] == -s["net_cents"] and abs(b["posted_date"] - s["paid_on"]) <= window)
    matched, used = set(), set()
    for _, _, sid, key in pairs:
        if sid not in matched and key not in used:
            matched.add(sid)
            used.add(key)
    out = []
    for s in paid:
        # Only once the bank statements for the whole window are imported; before that "missing" means nothing
        if s["id"] in matched or s["paid_on"] - window < first or s["paid_on"] + window > last:
            continue
        out.append(Alert(CODE, str(s["id"]), f"Settlement #{s['id']} for {s['person']} is marked paid ({s['net_cents'] / 100:,.2f}), but no such bank payment was found",
                         truck_id=s["truck_id"], person_id=s["person_id"], entity_id=s["entity_id"], amount_cents=s["net_cents"], period_start=s["paid_on"],
                         evidence={"settlement_id": s["id"], "rows": [{"paid_on": s["paid_on"], "method": s["paid_method"], "net_cents": s["net_cents"], "window_days": window.days}]}))
    return out


def load(ctx: RuleContext, params: dict):
    days = {"window": int(params.get("window_days", 7))}
    paid = ctx.q("""select s.id, p.full_name person, s.person_id, s.truck_id, s.entity_id, s.net_cents, (s.paid_at at time zone 'America/Chicago')::date paid_on, s.paid_method
                      from settlements s join people p on p.id = s.person_id
                     where s.status = 'paid' and s.net_cents > 0 and coalesce(s.paid_method, '') !~* '^cash$'
                       and (s.paid_at at time zone 'America/Chicago')::date between %(start)s - 2 * %(window)s::int and %(end)s + 2 * %(window)s::int""", days)
    bank = ctx.q("""select t.bank_tx_id || ':' || coalesce(t.split_id, 0) as key, t.posted_date, t.amount_cents, coalesce(t.payee, '') || ' ' || t.description as text
                      from bank_tx_lines t left join import_batches b on b.id = t.batch_id
                     where b.voided_at is null and t.amount_cents < 0
                       and t.posted_date between %(start)s - 3 * %(window)s::int and %(end)s + 3 * %(window)s::int""", days)
    return paid, bank


def run(ctx: RuleContext, params: dict) -> list[Alert]:
    # Neighbouring months take part in the matching (a payment can only be used once), but only this month is reported
    return [a for a in detect(*load(ctx, params), params) if ctx.start <= a.period_start <= ctx.end]
