"""Bank and card statements (CSV). Presets per account format; everything categorized by rules after import."""
from __future__ import annotations

import re
from collections import Counter

from ..common import Mapping, RowError, cents, data_rows, map_columns, parse_date
from .base import Context, Importer
from .util import raw

PAYMENT = re.compile(r"\b(autopay|thank you|(?:online|internet|mobile|card|automatic)\s+payment|payment\s+(?:received|thank|credited))\b", re.I)
GENERIC = {
    "date": ["Posting Date", "Posted Date", "Post Date", "Transaction Date", "Trans. Date", "Date"],
    "description": ["Description", "Transaction Description", "Details", "Memo", "Name", "Payee"],
    "payee": ["Payee", "Merchant", "Counterparty", "Appears On Your Statement As"],
    "amount": ["Amount", "Transaction Amount", "Net Amount"],
    "debit": ["Debit", "Withdrawals", "Withdrawal", "Money Out", "Charges"],
    "credit": ["Credit", "Deposits", "Deposit", "Money In", "Payments"],
}


class BankImporter(Importer):
    source = "bank"
    table = "bank_tx"
    aliases = GENERIC
    required = ["date", "description"]
    needs_account = True

    def mapping(self, rows, ctx: Context) -> Mapping:
        fmt = ctx.account["import_format"]
        if fmt == "wells_fargo" and rows and len(rows[0]) >= 5 and parse_date_safe(rows[0][0]):
            # Wells Fargo CSV has no header: date, amount, *, check#, description
            m = Mapping({"date": 0, "amount": 1, "description": 4, "payee": None, "debit": None, "credit": None},
                        ["Date", "Amount", "*", "Check", "Description"], -1)
            return m
        m = map_columns(rows, self.aliases, self.required)
        if not m.missing and m.columns.get("amount") is None and m.columns.get("debit") is None:
            m.missing.append("amount (or debit/credit)")
        if not m.missing and m.columns.get("amount") is not None and ctx.account["kind"] == "credit_card" and fmt != "amex":
            ctx.cache["charges_positive"] = self.charges_positive(rows, m, ctx)
        elif not m.missing and ctx.account["kind"] != "credit_card" and any("thank you" in str(m.get(r, "description") or "").lower() for _, r in data_rows(rows, m)):
            ctx.warnings.append("This looks like a credit card statement, but the chosen account isn't a credit card. Check the account: with the wrong one, purchases can be saved as money in.")
        return m

    @staticmethod
    def charges_positive(rows, m, ctx) -> bool:
        """Some cards print purchases as positive numbers, some as negative. Payments to the card always have the other sign,
        so they decide; without one, purchases are the majority of a statement. The preview says what was assumed."""
        paid, all_ = [], []
        for _, row in data_rows(rows, m):
            try:
                amt = cents(m.get(row, "amount"))
            except RowError:
                continue
            if amt:
                all_.append(amt)
                if PAYMENT.search(str(m.get(row, "description") or "")):
                    paid.append(amt)
        votes = [-a for a in paid] or all_
        plus = sum(a > 0 for a in votes) * 2 > len(votes)
        if plus:
            ctx.warnings.append("This card lists purchases as positive amounts. They are saved as money out. Check the preview: purchases should be negative.")
        return plus

    def parse(self, m, row, ctx):
        d = parse_date(m.get(row, "date"))
        desc = m.get(row, "description")
        if not d or not desc:
            raise RowError("missing date or description")
        if m.columns.get("amount") is not None:
            amt = cents(m.get(row, "amount"))
            if amt is None:
                raise RowError("missing amount")
            if ctx.account["import_format"] == "amex" or (ctx.account["kind"] == "credit_card" and ctx.cache.get("charges_positive")):
                amt = -amt  # Amex lists charges as positive numbers; we store money out as negative
        else:
            d_raw, c_raw = cents(m.get(row, "debit")), cents(m.get(row, "credit"))
            if d_raw is None and c_raw is None:
                raise RowError("missing amount")
            amt = abs(c_raw or 0) - abs(d_raw or 0)
        key = (d, amt, str(desc))
        seen = ctx.cache.setdefault("seq", Counter())
        seen[key] += 1
        return [dict(account_id=ctx.account["id"], posted_date=d, description=str(desc).strip(), payee=m.get(row, "payee"),
                     amount_cents=amt, entity_id=ctx.account["entity_id"], is_personal=not ctx.account["is_business"],
                     seq=seen[key], raw=raw(m, row))]

    def period(self, records):
        ds = [r["posted_date"] for r in records]
        return (min(ds), max(ds)) if ds else None


def parse_date_safe(v):
    try:
        return parse_date(v)
    except RowError:
        return None
