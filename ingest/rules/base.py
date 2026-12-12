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


def save(conn, a: Alert, default_severity: str) -> bool:
    cur = conn.execute(
        """insert into alerts (rule_code, severity, dedupe_key, title, entity_id, truck_id, person_id, amount_cents,
                               period_start, period_end, evidence)
           values (%s,%s,%s,%s,coalesce(%s,(select entity_id from trucks where id = %s)),%s,%s,%s,%s,%s,%s::jsonb)
           on conflict (org_id, dedupe_key) do nothing returning id""",
        (a.rule_code, a.severity or default_severity, f"{a.rule_code}:{a.key}", a.title, a.entity_id, a.truck_id, a.truck_id,
         a.person_id, a.amount_cents, a.period_start, a.period_end, json.dumps(a.evidence, default=str)),
    )
    return cur.fetchone() is not None
