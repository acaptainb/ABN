"""Common US statement layouts, written from memory of the usual exports (made-up transactions). Purchases must always be money out."""
from types import SimpleNamespace

import pytest

from ingest.common import data_rows, read_table
from ingest.importers.bank import BankImporter

CHECKING, CARD = "checking", "credit_card"
LAYOUTS = {
    "chase checking": (CHECKING, "chase", """Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,12/01/2026,"TCS FUEL 123",-512.33,ACH_DEBIT,1000.00,,
CREDIT,12/02/2026,"BROKER PAYMENT",2450.00,ACH_CREDIT,3450.00,,
"""),
    "chase card": (CARD, "chase", """Transaction Date,Post Date,Description,Category,Type,Amount,Memo
12/01/2026,12/02/2026,TRUCK WASH,Automotive,Sale,-512.33,
12/02/2026,12/02/2026,Payment Thank You-Mobile,,Payment,2450.00,
"""),
    "bank of america checking": (CHECKING, "bank_of_america", """Description,,Summary Amt.
Beginning balance as of 12/01/2026,,"1,000.00"
Total credits,,"2,450.00"

Date,Description,Amount,Running Bal.
12/01/2026,Beginning balance as of 12/01/2026,,"1,000.00"
12/01/2026,"TCS FUEL 123","-512.33","487.67"
12/02/2026,"BROKER DEPOSIT","2,450.00","2,937.67"
"""),
    "bank of america card": (CARD, "bank_of_america", """Posted Date,Reference Number,Payee,Address,Amount
12/01/2026,123,"TRUCK WASH","JOLIET IL",-512.33
12/02/2026,124,"PAYMENT - THANK YOU","",2450.00
"""),
    "wells fargo": (CHECKING, "wells_fargo", '''"12/01/2026","-512.33","*","","TCS FUEL 123"
"12/02/2026","2450.00","*","","BROKER DEPOSIT"
'''),
    "capital one card": (CARD, "generic", """Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit
2026-12-01,2026-12-02,1234,TRUCK WASH,Auto,512.33,
2026-12-02,2026-12-02,1234,CAPITAL ONE AUTOPAY PYMT,Payment,,2450.00
"""),
    "citi card": (CARD, "generic", """Status,Date,Description,Debit,Credit,Member Name
Cleared,12/01/2026,"TRUCK WASH",512.33,,X
Cleared,12/02/2026,"ONLINE PAYMENT, THANK YOU",,-2450.00,X
"""),
    "discover card": (CARD, "generic", """Trans. Date,Post Date,Description,Amount,Category
12/01/2026,12/02/2026,"TRUCK WASH",512.33,Auto
12/02/2026,12/02/2026,"INTERNET PAYMENT - THANK YOU",-2450.00,Payments and Credits
"""),
    "amex": (CARD, "amex", """Date,Description,Amount
12/01/2026,TRUCK WASH,512.33
12/02/2026,ONLINE PAYMENT - THANK YOU,-2450.00
"""),
}


def read(tmp_path, kind, fmt, text):
    p = tmp_path / "s.csv"
    p.write_text(text)
    ctx = SimpleNamespace(account={"id": 1, "entity_id": 1, "kind": kind, "import_format": fmt, "is_business": True}, cache={}, warnings=[])
    rows, imp = read_table(p), BankImporter()
    m = imp.mapping(rows, ctx)
    assert not m.missing, m.missing
    got, bad = [], []
    for _, r in data_rows(rows, m):
        try:
            got += imp.parse(m, r, ctx)
        except Exception as e:  # noqa: BLE001
            bad.append((r, str(e)))
    return got, bad, ctx.warnings


@pytest.mark.parametrize("name", LAYOUTS)
def test_money_out_is_negative(tmp_path, name):
    got, _, _ = read(tmp_path, *LAYOUTS[name])
    assert [(str(r["posted_date"])[:7], r["amount_cents"]) for r in got] == [("2026-12", -51233), ("2026-12", 245000)]
    assert all(len(r["description"]) > 3 for r in got)


def test_card_without_a_payment_row_goes_by_the_majority(tmp_path):
    head = "Trans. Date,Post Date,Description,Amount,Category\n"
    got, _, warn = read(tmp_path, CARD, "generic", head + "12/01/2026,12/01/2026,FUEL,10.00,x\n12/01/2026,12/01/2026,TIRES,20.00,x\n12/01/2026,12/01/2026,REFUND,-5.00,x\n")
    assert [r["amount_cents"] for r in got] == [-1000, -2000, 500] and "positive" in warn[0]
    got, _, warn = read(tmp_path, CARD, "generic", head + "12/01/2026,12/01/2026,FUEL,-10.00,x\n")
    assert [r["amount_cents"] for r in got] == [-1000] and warn == []


def test_card_file_on_a_checking_account_is_pointed_out(tmp_path):
    for name in ("discover card", "chase card"):
        assert "credit card statement" in read(tmp_path, CHECKING, "generic", LAYOUTS[name][2])[2][0]
    for name in ("chase checking", "bank of america checking", "wells fargo"):
        assert read(tmp_path, *LAYOUTS[name])[2] == []
