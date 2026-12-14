"""Each rule: detect(data, params) → list[Alert] (pure, unit-tested) and load(ctx) → data (SQL)."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal


@dataclass
class Alert:
    rule_code: str
    key: str                      # stable id so re-running never duplicates
    title: str
    truck_id: int | None = None
    person_id: int | None = None
    entity_id: int | None = None
    amount_cents: int | None = None
    period_start: date | None = None
    period_end: date | None = None
    evidence: dict = field(default_factory=dict)
    severity: str | None = None   # overrides the rule's default (e.g. F2 escalation)


@dataclass
class RuleContext:
    conn: object
    start: date
    end: date

    def q(self, sql: str, params: dict | None = None) -> list[dict]:
        rows = self.conn.execute(sql, {"start": self.start, "end": self.end, **(params or {})}).fetchall()
        # SQL sums of cents come back as Decimal; keep money as int cents in rule code
        for r in rows:
            for k, v in r.items():
                if k.endswith("_cents") and isinstance(v, Decimal):
                    r[k] = int(v)
        return rows


def excepted(a: Alert, exceptions: list[dict], today: date) -> bool:
    """A person said this is fine: every condition they set must fit. Above the amount, or after the date, it's an alert again."""
    text = f"{a.title} {json.dumps(a.evidence, default=str, ensure_ascii=False)}".lower()
    return any(e["rule_code"] == a.rule_code and (e["until"] is None or e["until"] >= today)
               and (e["truck_id"] is None or e["truck_id"] == a.truck_id) and (e["person_id"] is None or e["person_id"] == a.person_id)
               and (not e["text_contains"] or e["text_contains"].strip().lower() in text)
               and (e["max_cents"] is None or abs(a.amount_cents or 0) <= e["max_cents"]) for e in exceptions)


CLOSED = "Closed by itself: this is no longer the case."


def save(conn, a: Alert, default_severity: str) -> bool:
    """New → True. One that is still open gets today's numbers; one that closed by itself opens again; one a person closed stays closed."""
    cur = conn.execute(
        """insert into alerts (rule_code, severity, dedupe_key, title, entity_id, truck_id, person_id, amount_cents,
                               period_start, period_end, evidence)
           values (%s,%s,%s,%s,coalesce(%s,(select entity_id from trucks where id = %s)),%s,%s,%s,%s,%s,%s::jsonb)
           on conflict (org_id, dedupe_key) do update set title = excluded.title, amount_cents = excluded.amount_cents, period_end = excluded.period_end, evidence = excluded.evidence,
              status = 'open', note = case when alerts.status = 'open' then alerts.note end, closed_at = null
            where (alerts.status = 'open' and alerts.title is distinct from excluded.title) or (alerts.status = 'explained' and alerts.note = %s)
           returning xmax = 0 as new""",
        (a.rule_code, a.severity or default_severity, f"{a.rule_code}:{a.key}", a.title, a.entity_id, a.truck_id, a.truck_id,
         a.person_id, a.amount_cents, a.period_start, a.period_end, json.dumps(a.evidence, default=str), CLOSED),
    )
    r = cur.fetchone()
    return bool(r and r["new"])


def close_gone(conn, code: str, still: list[Alert], start: date, end: date) -> int:
    """Missing paperwork that has come in since: close those alerts. Never one that a person has written on."""
    return conn.execute("""update alerts a set status = 'explained', note = %s, closed_at = now()
                            where rule_code = %s and status = 'open' and period_start between %s and %s and not dedupe_key = any(%s)
                              and not exists (select 1 from alert_notes n where n.alert_id = a.id)""", (CLOSED, code, start, end, [f"{code}:{x.key}" for x in still])).rowcount
