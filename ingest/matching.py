"""Which invoices does a bank deposit pay? Proposals only: a person confirms them, nothing is posted here.

Brokers and factors pay several invoices at once and often keep a small fee, so a set of invoices matches when it adds up to
the deposit within $30. With many open invoices some set nearly always adds up by chance, so each proposal says how sure it is.
"""
from __future__ import annotations

import re
from bisect import bisect_left
from itertools import combinations

TOLERANCE_CENTS = 3000
MAX_CANDIDATES = 20
DAYS = 60


def subsets_near(amounts: list[int], target: int, tolerance: int = TOLERANCE_CENTS, keep: int = 50) -> tuple[list[tuple[int, tuple[int, ...]]], int]:
    """Best index sets whose sum is within `tolerance` of `target` (closest, then fewest), and how many sets fit in all.

    Meet in the middle: two halves of at most 2^10 sums each, instead of trying 2^20 sets.
    """
    if len(amounts) > MAX_CANDIDATES:
        raise ValueError(f"at most {MAX_CANDIDATES} candidates")
    half = len(amounts) // 2

    def sums(idx: range) -> list[tuple[int, tuple[int, ...]]]:
        return [(sum(amounts[i] for i in c), c) for n in range(len(idx) + 1) for c in combinations(idx, n)]

    right = sorted(sums(range(half, len(amounts))))
    keys = [s for s, _ in right]
    found: list[tuple[int, tuple[int, ...]]] = []
    total = 0
    for s, left in sums(range(half)):
        i = bisect_left(keys, target - tolerance - s)
        while i < len(right) and keys[i] <= target + tolerance - s:
            picked = left + right[i][1]
            if picked:
                total += 1
                found.append((s + keys[i] - target, picked))
            i += 1
        if len(found) > 20_000:
            found = sorted(found, key=lambda x: (abs(x[0]), len(x[1]), x[1]))[:keep]
    return sorted(found, key=lambda x: (abs(x[0]), len(x[1]), x[1]))[:keep], total


def _words(name: str) -> set[str]:
    return {w for w in re.sub(r"[^a-z0-9 ]", " ", name.lower()).split() if len(w) > 2 and w not in {"inc", "llc", "ltd", "corp", "the", "and", "company"}}


def propose(deposit: dict, invoices: list[dict], limit: int = 5) -> list[dict]:
    """deposit: amount_cents, posted_date, text. invoices: invoice_id, invoice_number, customer_id, customer, issue_date, balance_cents.

    A deposit normally comes from one customer, so sets are built per customer.
    """
    by: dict[int, list[dict]] = {}
    for i in invoices:
        if i["balance_cents"] > 0 and abs((deposit["posted_date"] - i["issue_date"]).days) <= DAYS:
            by.setdefault(i["customer_id"], []).append(i)
    text = set(re.sub(r"[^a-z0-9 ]", " ", deposit["text"].lower()).split())
    out = []
    for rows in by.values():
        numbered = [r for r in rows if str(r["invoice_number"]).lower() in text]
        rows = sorted(rows, key=lambda r: (r not in numbered, abs((deposit["posted_date"] - r["issue_date"]).days), r["invoice_id"]))[:MAX_CANDIDATES]
        best, total = subsets_near([r["balance_cents"] for r in rows], deposit["amount_cents"])
        name = _words(rows[0]["customer"])
        named = bool(name) and name <= text
        for diff, picked in best[:limit]:
            exact_only = diff == 0 and sum(1 for d, _ in best if d == 0) == 1
            invs = [rows[i] for i in picked]
            sure = "high" if (named and (total == 1 or exact_only)) or (diff == 0 and total == 1) else "medium" if named or total == 1 or exact_only else "low"
            out.append({"customer_id": rows[0]["customer_id"], "customer": rows[0]["customer"], "confidence": sure, "named_in_bank_text": named,
                        "invoices": [{"invoice_id": i["invoice_id"], "invoice_number": i["invoice_number"], "balance_cents": i["balance_cents"]} for i in invs],
                        "invoice_total_cents": sum(i["balance_cents"] for i in invs), "difference_cents": -diff, "other_matches": total - 1})
    rank = {"high": 0, "medium": 1, "low": 2}
    return sorted(out, key=lambda p: (rank[p["confidence"]], abs(p["difference_cents"]), len(p["invoices"])))[:limit]


def run(conn, bank_tx_id: int | None = None, days: int = 120) -> dict:
    """Proposals for deposits that aren't linked to a customer payment yet."""
    deposits = conn.execute(
        """select t.id, t.posted_date, t.amount_cents, t.entity_id, t.description, concat_ws(' ', t.payee, t.description) as text
             from bank_tx t left join categories c on c.id = t.category_id left join import_batches b on b.id = t.batch_id
            where t.amount_cents > 0 and b.voided_at is null and not t.is_personal and coalesce(c.kind, 'revenue') = 'revenue'
              and not exists (select 1 from customer_payments p where p.bank_tx_id = t.id)
              and (t.id = %(id)s or (%(id)s::bigint is null and t.posted_date > current_date - %(days)s::int))
            order by t.posted_date desc, t.id limit 200""", {"id": bank_tx_id, "days": days}).fetchall()
    invoices = conn.execute(
        """select b.invoice_id, b.invoice_number, b.customer_id, c.name customer, b.entity_id, b.issue_date, b.balance_cents
             from invoice_balances b join customers c on c.id = b.customer_id where b.status = 'sent' and b.balance_cents > 0""").fetchall()
    out = []
    for d in deposits:
        found = propose(d, [i for i in invoices if d["entity_id"] is None or i["entity_id"] == d["entity_id"]])
        if found:
            out.append({"bank_tx_id": d["id"], "posted_date": d["posted_date"], "amount_cents": d["amount_cents"], "description": d["description"], "proposals": found})
    return {"deposits_checked": len(deposits), "matches": out}
