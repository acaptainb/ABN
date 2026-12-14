"""Is this the same company under another spelling?  "C.H. Robinson Worldwide, Inc." and "CH ROBINSON WORLDWIDE INC" are.

same(a, b)     the names differ only in case, punctuation, "&"/"and", "The", and Inc/LLC/Corp… → treated as one company
alike(a, b)    close enough that a person should look → only ever a question, never joined automatically
"""
from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher

LEGAL = {"inc", "incorporated", "llc", "corp", "corporation", "co", "company", "ltd", "limited", "lp", "llp", "pllc"}
# Words half the industry has in its name: sharing only these means nothing.
COMMON = {"logistics", "freight", "transport", "transportation", "trucking", "brokerage", "brokers", "broker", "services", "service", "solutions", "group", "express",
          "global", "worldwide", "international", "america", "american", "usa", "us", "national", "carriers", "lines", "systems", "supply", "chain", "and", "of", "the"}


def words(name: str | None) -> list[str]:
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"['’.]", "", s.replace("&", " and "))                      # C.H. → ch, L.L.C. → llc
    w = re.findall(r"[a-z0-9]+", s)
    joined: list[str] = []
    for x in w:                                                             # "C H Robinson" → ch robinson
        if len(x) == 1 and joined and joined[-1].startswith("\0"):
            joined[-1] += x
        else:
            joined.append("\0" + x if len(x) == 1 else x)
    w = [x.lstrip("\0") for x in joined]
    if len(w) > 1 and w[0] == "the":
        w = w[1:]
    while len(w) > 1 and w[-1] in LEGAL:
        w = w[:-1]
    return w


def key(name: str | None) -> str:
    return "".join(words(name))                                             # "Land Star" = "Landstar"


def same(a: str | None, b: str | None) -> bool:
    return bool(key(a)) and key(a) == key(b)


def alike(a: str | None, b: str | None) -> bool:
    wa, wb = words(a), words(b)
    da, db = set(wa) - COMMON, set(wb) - COMMON
    if not da or not db:
        return False
    if same(a, b) or da == db:             # Coyote / Coyote Logistics
        return True
    ka, kb = "".join(x for x in wa if x in da), "".join(x for x in wb if x in db)
    return min(len(ka), len(kb)) >= 6 and SequenceMatcher(None, ka, kb, autojunk=False).ratio() >= 0.88      # a typo


def mc_digits(mc: str | None) -> str | None:
    return re.sub(r"\D", "", mc or "").lstrip("0") or None


def saved(conn) -> list[dict]:
    """Every customer; a merged one stands for the customer it was merged into, so its old spelling still works."""
    return conn.execute("select coalesce(merged_into, id) id, name, mc from customers order by merged_into is not null, id").fetchall()


def find(customers: list[dict], name: str | None, mc: str | None = None) -> tuple[dict | None, list[dict]]:
    """customers: id, name, mc. → (the same company or None, others that look like it). The MC number decides before the name:
    two companies with different MC numbers are never called alike, only an identical name still counts as the same."""
    mc = mc_digits(mc)
    for c in customers:
        if mc and mc_digits(c["mc"]) == mc:
            return c, []
    exact = [c for c in customers if same(c["name"], name)]
    if exact:
        return min(exact, key=lambda c: ((c["name"] or "").lower() != (name or "").lower(), c["id"])), []
    near = {c["id"]: c for c in reversed(customers) if alike(c["name"], name) and not (mc and mc_digits(c["mc"]))}      # one line per company
    return None, list(near.values())[::-1][:3]


def duplicates(customers: list[dict]) -> list[tuple[dict, dict]]:
    """Pairs of customers that are probably one company, oldest first."""
    out = []
    xs = sorted(customers, key=lambda c: c["id"])
    for i, a in enumerate(xs):
        for b in xs[i + 1:]:
            ma, mb = mc_digits(a["mc"]), mc_digits(b["mc"])
            if (ma and ma == mb) or (not (ma and mb) and alike(a["name"], b["name"])):
                out.append((a, b))
    return out
