"""Is this broker real? The MC number is looked up at FMCSA and the sender's email domain is compared with the broker's known one.

FMCSA needs a free key (FMCSA_WEBKEY, from mobile.fmcsa.dot.gov → My WebKeys). Only the MC number is sent. Without the key the
email check still works. FMCSA's answer is cached for 7 days per customer. It doesn't say how old an authority is, so that stays unknown.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request

BASE = "https://mobile.fmcsa.dot.gov/qc/services/carriers/docket-number/"
FREE_MAIL = frozenset("gmail.com yahoo.com outlook.com hotmail.com aol.com icloud.com live.com msn.com proton.me protonmail.com mail.com gmx.com ymail.com".split())
CACHE_DAYS = 7


def digits(mc) -> str:
    return re.sub(r"\D", "", str(mc or "")).lstrip("0")


def domain(address) -> str:
    m = re.search(r"@([\w.-]+\.\w+)", str(address or ""))
    return m.group(1).lower() if m else ""


def same_company(a: str, b: str) -> bool:
    """mail.broker.com and broker.com are the same; broker-freight.com is not."""
    return a == b or a.endswith("." + b) or b.endswith("." + a)


def judge(answer) -> tuple[str, str, str | None]:
    """FMCSA's JSON → (status, reason, legal name). FMCSA doesn't document every field, so nothing is assumed when one is missing."""
    content = answer.get("content") if isinstance(answer, dict) else None
    rows = content if isinstance(content, list) else [content] if isinstance(content, dict) else []
    carriers = [r.get("carrier", r) for r in rows if isinstance(r, dict)]
    carriers = [c for c in carriers if isinstance(c, dict) and (c.get("legalName") or c.get("dotNumber"))]
    if not carriers:
        return "not_found", "FMCSA has no company with this MC number", None
    c = carriers[0]
    yes = lambda *names: next((str(c[n]).strip().upper() for n in names if c.get(n) not in (None, "")), None)  # noqa: E731
    name = c.get("legalName")
    if yes("outOfService") == "Y" or yes("oosDate", "outOfServiceDate"):
        return "out_of_service", f"Out of service since {c.get('oosDate') or c.get('outOfServiceDate') or 'an unknown date'}", name
    broker = yes("brokerAuthorityStatus")
    if broker == "A":
        return "active", "Broker authority is active", name
    if broker:
        return "inactive", "No active broker authority", name
    allowed = yes("allowedToOperate", "allowToOperate")
    if allowed == "Y":
        return "active", "Allowed to operate; FMCSA's answer didn't include broker authority", name
    return ("inactive", "Not allowed to operate", name) if allowed == "N" else ("unknown", "FMCSA's answer didn't include a status", name)


def lookup(mc: str) -> tuple[str, str, str | None]:
    key = os.environ.get("FMCSA_WEBKEY", "").strip()
    if not key:
        return "not_checked", "FMCSA check is off (no FMCSA_WEBKEY)", None
    try:
        with urllib.request.urlopen(urllib.request.Request(f"{BASE}{mc}?webKey={key}", headers={"accept": "application/json"}), timeout=15) as r:
            return judge(json.loads(r.read()))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return judge({})
        return "not_checked", "FMCSA didn't accept the key" if e.code in (401, 403) else f"FMCSA answered with error {e.code}", None
    except Exception as e:  # noqa: BLE001 — never put the address (it holds the key) into a message
        return "not_checked", f"FMCSA couldn't be reached ({type(e).__name__})", None


def check_broker(conn, broker: dict, sender: str | None, customer_id: int | None) -> dict | None:
    """→ {status, mc, legal_name, reason, level: ok|amber|red, domain_match, authority_age_days}. None when there's nothing to go on."""
    mc = digits(broker.get("mc"))
    cust = conn.execute("""select id, name, email, mc, verified_domains, fmcsa_status, fmcsa_checked_at > now() - make_interval(days => %s) fresh
                             from customers where id = %s""", (CACHE_DAYS, customer_id)).fetchone() if customer_id else None
    known_mc = digits(cust["mc"]) if cust else ""
    mc = mc or known_mc
    sent_from = domain(sender)
    if not mc and not sent_from:
        return None
    reasons, legal = [], None
    if not mc:
        status = None
        reasons.append("No MC number on the document")
    elif cust and cust["fresh"] and cust["fmcsa_status"] and known_mc in ("", mc):
        status = cust["fmcsa_status"]
        reasons.append("Checked with FMCSA in the last 7 days")
    else:
        status, why, legal = lookup(mc)
        reasons.append(why)
        if cust and status != "not_checked" and known_mc in ("", mc):
            conn.execute("update customers set fmcsa_status = %s, fmcsa_checked_at = now() where id = %s", (status, cust["id"]))
    other_mc = bool(known_mc and mc != known_mc)
    if other_mc:
        reasons.append(f"MC {mc} isn't the one saved for {cust['name']} (MC {known_mc})")

    # Double brokering usually shows up here: a known broker's name, but the email comes from somewhere else
    known = [d.lower().lstrip("@") for d in (cust["verified_domains"] or [])] if cust else []
    if not known and cust and domain(cust["email"]) and domain(cust["email"]) not in FREE_MAIL:
        known = [domain(cust["email"])]
    on_paper = domain(broker.get("email"))
    match = None
    if sent_from and known:
        match = any(same_company(sent_from, k) for k in known)
        if not match:
            reasons.append(f"Sent from {sent_from}, but this broker uses {', '.join(known)}")
    elif sent_from and on_paper and on_paper not in FREE_MAIL:
        match = same_company(sent_from, on_paper)
        if not match:
            reasons.append(f"Sent from {sent_from}, but the document shows {on_paper}")
    elif sent_from in FREE_MAIL:
        reasons.append(f"Sent from a free mailbox ({sent_from})")
    red = status in ("inactive", "out_of_service", "not_found")
    amber = match is False or other_mc or sent_from in FREE_MAIL or status in (None, "unknown", "not_checked")
    return {"status": None if status == "not_checked" else status, "mc": mc or None, "legal_name": legal, "reason": "; ".join(reasons),
            "level": "red" if red else "amber" if amber else "ok", "domain_match": match, "authority_age_days": None}
