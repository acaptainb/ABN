"""B1 — unknown payee. B2 — possible double payment. B3 — large uncategorized transaction."""
import re
from datetime import timedelta

from .base import Alert, RuleContext


def _norm(s: str | None) -> str:
    return re.sub(r"[^a-z ]", "", (s or "").lower()).strip()


_RAILS = re.compile(r"\b(zelle|moneygram|paysend|venmo|cash app|payment to|transfer to|to|conf|confirmation|ref|id|ach|web|ppd|ccd|debit|withdrawal|online|payment)\b")


def payee_key(r: dict) -> str:
    """Who got the money, without the reference numbers and the payment method that change every time."""
    return " ".join(_RAILS.sub(" ", _norm(r["payee"] or r["description"])).split())[:24]


def _which(r: dict) -> set[str]:
    """Numbers that say which loan, truck or account it was for: “TRUCK FINANCE #2” and “#4” are two bills, not one paid twice."""
    s = re.sub(r"\b(?:ref|reference|conf|confirmation|trace|trn|trans|transaction|id)\b[ .:#]*\w+", " ", (r["description"] or "").lower())
    return set() if "check" in s else {m.lstrip("0") for m in re.findall(r"(?:#|\b(?:unit|truck|trailer|loan|acct|account|policy|lease)\b[ .:#]*)(\w*\d\w*)", s)}


def _line(r: dict) -> dict:
    return {"date": r["posted_date"], "description": r["description"], "payee": r["payee"], "amount_cents": r["amount_cents"]}


def detect_b1(rows: list[dict], known: list[str], params: dict, seen: frozenset[str] | set[str] = frozenset()) -> list[Alert]:
    """One alert per payee and month. seen: payees already paid and categorized in earlier months (not as driver or owner pay)."""
    minimum = int(params.get("min_amount_cents", 20000))
    names = [_norm(k) for k in known if _norm(k)]
    by: dict[tuple, list[dict]] = {}
    for r in rows:
        if -r["amount_cents"] < minimum:
            continue
        # Payment rails (Zelle, MoneyGram…) say nothing about who got the money, so they never count as "known"
        text = _norm(f"{r['payee'] or ''} {r['description']}")
        text = re.sub(r"\b(zelle|moneygram|paysend|venmo|cash app|payment to|transfer to|to)\b", " ", text)
        if not any(n in text for n in names) and payee_key(r) not in seen:
            by.setdefault((payee_key(r) or str(r["id"]), r["posted_date"].replace(day=1), r["entity_id"]), []).append(r)
    out = []
    for (who, month, entity), rs in by.items():
        rs.sort(key=lambda r: r["posted_date"])
        total = -sum(r["amount_cents"] for r in rs)
        out.append(Alert("B1", f"{who}:{month}:{entity}", f"{total / 100:,.0f} sent to a payee not on the roster or vendor list" + (f" ({len(rs)} payments)" if len(rs) > 1 else ""),
                         entity_id=entity, amount_cents=-total, period_start=rs[0]["posted_date"], period_end=rs[-1]["posted_date"], evidence={"rows": [_line(r) for r in rs[:50]]}))
    return out


def detect_b2(rows: list[dict], params: dict) -> list[Alert]:
    window = timedelta(days=int(params.get("window_days", 5)))
    same: dict[tuple, list[dict]] = {}
    for r in sorted(rows, key=lambda r: (r["posted_date"], r["id"])):
        same.setdefault((r["account_id"], r["amount_cents"], payee_key(r) or _norm(r["description"])[:20]), []).append(r)
    out = []
    for rs in same.values():
        left = rs[:]
        while left:
            a = left.pop(0)
            group = [a]
            for b in left[:]:
                different = (_which(a) and _which(b) and not _which(a) & _which(b)) or (a.get("truck_id") and b.get("truck_id") and a["truck_id"] != b["truck_id"])
                if b["posted_date"] - group[-1]["posted_date"] <= window and not different:
                    group.append(b)
                    left.remove(b)
            if len(group) > 1:
                out.append(Alert("B2", f"{a['id']}:{group[1]['id']}", f"Same payee and amount ({-a['amount_cents'] / 100:,.2f}) {'twice' if len(group) == 2 else f'{len(group)} times'} within {max((group[-1]['posted_date'] - a['posted_date']).days, 1)} days",
                                 entity_id=a["entity_id"], amount_cents=a["amount_cents"] * (len(group) - 1), period_start=a["posted_date"], period_end=group[-1]["posted_date"],
                                 evidence={"rows": [_line(r) for r in group]}))
    return out


def detect_b3(rows: list[dict], params: dict) -> list[Alert]:
    """One alert per account and month: after a first import there can be hundreds of lines."""
    by: dict[tuple, list[dict]] = {}
    for r in sorted(rows, key=lambda r: r["posted_date"]):
        by.setdefault((r["account_id"], r["posted_date"].replace(day=1)), []).append(r)
    out = []
    for (account, month), rs in by.items():
        total = sum(abs(r["amount_cents"]) for r in rs)
        out.append(Alert("B3", f"{account}:{month}", f"{total / 100:,.0f} uncategorized for over {params.get('age_days', 7)} days" + (f" ({len(rs)} lines)" if len(rs) > 1 else ""),
                         entity_id=rs[0]["entity_id"], amount_cents=total, period_start=rs[0]["posted_date"], period_end=rs[-1]["posted_date"], evidence={"rows": [_line(r) for r in rs[:50]]}))
    return out


def load_out(ctx: RuleContext):
    return ctx.q("""select t.id, t.account_id, t.posted_date, t.description, t.payee, t.amount_cents, t.entity_id, t.truck_id, c.kind
                      from bank_tx t left join categories c on c.id = t.category_id
                     where t.posted_date between %(start)s and %(end)s and t.amount_cents < 0
                       and coalesce(c.kind, 'cost') not in ('transfer', 'ignore')""")


def load_known(ctx: RuleContext) -> list[str]:
    rows = ctx.q("""select full_name n from people union all select unnest(aliases) from people
                    union all select name from vendors union all select unnest(aliases) from vendors
                    union all select cr.pattern from category_rules cr join categories c on c.id = cr.category_id
                     where cr.active and coalesce(c.pnl_bucket, '') not in ('driver_pay', 'owner_pay')""")
    return [r["n"] for r in rows]


def load_b3(ctx: RuleContext, params: dict):
    return ctx.q("""select id, account_id, posted_date, description, payee, amount_cents, entity_id from bank_tx
                     where category_id is null and not exists (select 1 from bank_tx_splits s where s.bank_tx_id = bank_tx.id) and abs(amount_cents) >= %(min)s and posted_date < current_date - %(age)s::int
                       and posted_date between %(start)s and %(end)s""", {"min": int(params.get("min_amount_cents", 100000)), "age": int(params.get("age_days", 7))})


def load_seen(ctx: RuleContext) -> set[str]:
    return {payee_key(r) for r in ctx.q("""select distinct t.payee, t.description from bank_tx t join categories c on c.id = t.category_id
                                            where t.posted_date < %(start)s and t.amount_cents < 0 and c.kind = 'cost' and coalesce(c.pnl_bucket, '') not in ('driver_pay', 'owner_pay')""")} - {""}
