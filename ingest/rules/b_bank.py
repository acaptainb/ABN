"""B1 — unknown payee. B2 — possible double payment. B3 — large uncategorized transaction."""
import re
from datetime import timedelta

from .base import Alert, RuleContext


def _norm(s: str | None) -> str:
    return re.sub(r"[^a-z ]", "", (s or "").lower()).strip()


def detect_b1(rows: list[dict], known: list[str], params: dict) -> list[Alert]:
    minimum = int(params.get("min_amount_cents", 20000))
    names = [_norm(k) for k in known if _norm(k)]
    out = []
    for r in rows:
        if -r["amount_cents"] < minimum:
            continue
        # Payment rails (Zelle, MoneyGram…) say nothing about who got the money, so they never count as "known"
        text = _norm(f"{r['payee'] or ''} {r['description']}")
        text = re.sub(r"\b(zelle|moneygram|paysend|venmo|cash app|payment to|transfer to|to)\b", " ", text)
        if not any(n in text for n in names):
            out.append(Alert("B1", str(r["id"]), f"{-r['amount_cents'] / 100:,.0f} sent to a payee not on the roster or vendor list",
                             entity_id=r["entity_id"], amount_cents=r["amount_cents"], period_start=r["posted_date"],
                             evidence={"rows": [{"date": r["posted_date"], "description": r["description"], "payee": r["payee"], "amount_cents": r["amount_cents"]}]}))
    return out


def detect_b2(rows: list[dict], params: dict) -> list[Alert]:
    window = timedelta(days=int(params.get("window_days", 5)))
    rows = sorted(rows, key=lambda r: r["posted_date"])
    out = []
    for i, a in enumerate(rows):
        for b in rows[i + 1:]:
            if b["posted_date"] - a["posted_date"] > window:
                break
            same_who = _norm(a["payee"] or a["description"])[:20] == _norm(b["payee"] or b["description"])[:20]
            if same_who and a["amount_cents"] == b["amount_cents"] and a["account_id"] == b["account_id"]:
                out.append(Alert("B2", f"{a['id']}:{b['id']}", f"Same payee and amount ({-a['amount_cents'] / 100:,.2f}) twice within {window.days} days",
                                 entity_id=a["entity_id"], amount_cents=a["amount_cents"], period_start=a["posted_date"], period_end=b["posted_date"],
                                 evidence={"rows": [{"date": r["posted_date"], "description": r["description"], "amount_cents": r["amount_cents"]} for r in (a, b)]}))
    return out


def detect_b3(rows: list[dict], params: dict) -> list[Alert]:
    return [Alert("B3", str(r["id"]), f"{abs(r['amount_cents']) / 100:,.0f} uncategorized for over {params.get('age_days', 7)} days",
                  entity_id=r["entity_id"], amount_cents=r["amount_cents"], period_start=r["posted_date"],
                  evidence={"rows": [{"date": r["posted_date"], "description": r["description"], "amount_cents": r["amount_cents"]}]})
            for r in rows]


def load_out(ctx: RuleContext):
    return ctx.q("""select t.id, t.account_id, t.posted_date, t.description, t.payee, t.amount_cents, t.entity_id, c.kind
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
    return ctx.q("""select id, posted_date, description, amount_cents, entity_id from bank_tx
                     where category_id is null and not exists (select 1 from bank_tx_splits s where s.bank_tx_id = bank_tx.id) and abs(amount_cents) >= %(min)s and posted_date < current_date - %(age)s::int
                       and posted_date <= %(end)s""", {"min": int(params.get("min_amount_cents", 100000)), "age": int(params.get("age_days", 7))})
