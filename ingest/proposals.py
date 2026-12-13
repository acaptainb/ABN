"""AI operational proposals: draft customer invoices after verified POD, and detention charges when dwell exceeds free time.

Nothing is billed or invoiced automatically — every proposal lands in `ai_inbox` (`kind='proposal'`)
with deterministic checks for a person to approve or reject in 1 click.
"""
from __future__ import annotations

import json
import math
from datetime import datetime

from .common import CENTRAL


OUTDATED = "Replaced: the load changed after this was proposed"
DEFAULT_DETENTION_FREE_HOURS = 2.0
DEFAULT_DETENTION_RATE_CENTS = 5000  # $50.00 / hr


def _setting_float(conn, key: str, default: float) -> float:
    row = conn.execute("select value from settings where key = %s", (key,)).fetchone()
    if not row or row["value"] is None:
        return default
    try:
        return float(row["value"])
    except (TypeError, ValueError):
        return default


def _propose_invoices(conn, limit: int = 25) -> int:
    """Delivered/completed loads with verified POD, customer, and positive rate that have no non-void invoice yet."""
    loads = conn.execute(
        """select l.id, l.entity_id, l.customer_id, c.name customer, c.payment_terms_days,
                  coalesce(l.load_number, l.trip_id, '#' || l.id::text) ref,
                  l.origin_city, l.origin_state, l.dest_city, l.dest_state,
                  l.pu_date, l.del_date, l.revenue_cents
             from loads l
             join customers c on c.id = l.customer_id
            where l.dispatch_status in ('delivered', 'completed')
              and l.pod_verified
              and l.revenue_cents > 0
              and l.source <> 'relay'
              and not exists (
                select 1 from invoice_lines il join invoices i on i.id = il.invoice_id
                 where il.load_id = l.id and i.status <> 'void'
              )
              and not exists (
                select 1 from ai_inbox a
                 where a.proposal_type = 'invoice_draft' and a.result_note is distinct from %s
                   and (a.suggestions->>'load_id')::bigint = l.id
              )
            order by l.del_date desc nulls last, l.id desc
            limit %s""",
        (OUTDATED, limit),
    ).fetchall()
    made = 0
    for ld in loads:
        expenses = conn.execute(
            """select id, kind, amount_cents, note
                 from load_expenses e
                where e.load_id = %s and e.billable and e.amount_cents > 0
                  and not exists (
                    select 1 from invoice_lines il join invoices i on i.id = il.invoice_id
                     where il.load_expense_id = e.id and i.status <> 'void'
                  )
                order by e.id""",
            (ld["id"],),
        ).fetchall()
        exp_items = [
            {
                "load_expense_id": e["id"],
                "kind": e["kind"],
                "description": f"{e['kind'].replace('_', ' ').capitalize()} — load {ld['ref']}" + (f" ({e['note']})" if e["note"] else ""),
                "amount_cents": int(e["amount_cents"]),
            }
            for e in expenses
        ]
        total_cents = int(ld["revenue_cents"]) + sum(x["amount_cents"] for x in exp_items)
        lane = " → ".join(
            p for p in (
                ", ".join(x for x in (ld["origin_city"], ld["origin_state"]) if x),
                ", ".join(x for x in (ld["dest_city"], ld["dest_state"]) if x),
            ) if p
        )
        linehaul_desc = f"Load {ld['ref']}" + (f" ({lane})" if lane else "")
        title = f"Draft invoice · {ld['ref']} · {ld['customer']} · ${total_cents / 100:,.2f}"
        checks = [
            {"name": "Signed POD verified", "ok": True, "detail": "ready to bill"},
            {"name": "Customer recognized", "ok": True, "detail": ld["customer"]},
            {"name": "Positive linehaul rate", "ok": True, "detail": f"${ld['revenue_cents'] / 100:,.2f}"},
            {"name": "Billable accessorials included", "ok": True, "detail": f"{len(exp_items)} item(s)" if exp_items else "none pending"},
        ]
        suggestions = {
            "load_id": ld["id"],
            "load_number": ld["ref"],
            "entity_id": ld["entity_id"],
            "customer_id": ld["customer_id"],
            "customer": ld["customer"],
            "payment_terms_days": int(ld["payment_terms_days"] or 30),
            "linehaul_description": linehaul_desc,
            "rate_cents": int(ld["revenue_cents"]),
            "expenses": exp_items,
            "total_cents": total_cents,
        }
        extracted = {
            "doc_kind": "invoice",
            "summary": f"Load {ld['ref']} is delivered with a verified POD and no customer invoice yet.",
            "broker": {"name": ld["customer"], "mc": None, "email": None, "phone": None},
            "load_number": ld["ref"],
            "reference_numbers": None,
            "rate_total": round(total_cents / 100.0, 2),
            "line_items": [{"description": linehaul_desc, "amount": round(ld["revenue_cents"] / 100.0, 2)}]
            + [{"description": x["description"], "amount": round(x["amount_cents"] / 100.0, 2)} for x in exp_items],
            "equipment": None,
            "commodity": None,
            "weight_lbs": None,
            "loaded_miles": None,
            "stops": [],
            "payments": [],
            "evidence": [],
            "uncertain": [],
        }
        conn.execute(
            """insert into ai_inbox (source, kind, doc_kind, title, extracted, checks, suggestions, provider, model, proposal_type)
               values ('system', 'proposal', 'invoice', %s, %s::jsonb, %s::jsonb, %s::jsonb, 'rules', 'v1', 'invoice_draft')
               on conflict do nothing""",
            (title[:300], json.dumps(extracted), json.dumps(checks), json.dumps(suggestions)),
        )
        made += 1
    return made


def _propose_detention(conn, limit: int = 25) -> int:
    """Stops left in the last two weeks where the wait exceeded detention_free_hours by at least 15 minutes and no detention is on the load yet.
    The clock starts at the appointment when the truck came early: brokers don't pay for waiting before it."""
    free_hours = _setting_float(conn, "detention_free_hours", DEFAULT_DETENTION_FREE_HOURS)
    rate_cents_hr = int(round(_setting_float(conn, "detention_rate_cents", float(DEFAULT_DETENTION_RATE_CENTS))))
    if rate_cents_hr <= 0:
        return 0
    rows = conn.execute(
        """select s.id stop_id, s.load_id, s.kind stop_kind, s.facility, s.city, s.state,
                  s.arrived_at, s.departed_at,
                  extract(epoch from (s.departed_at - greatest(s.arrived_at, s.appt_start))) / 3600.0 as dwell_hours,
                  greatest(s.arrived_at, s.appt_start) as counts_from, s.arrived_at > coalesce(s.appt_end, s.appt_start) as came_late,
                  exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void') as invoiced,
                  l.customer_id, c.name customer,
                  coalesce(l.load_number, l.trip_id, '#' || l.id::text) ref
             from load_stops s
             join loads l on l.id = s.load_id
             left join customers c on c.id = l.customer_id
            where s.arrived_at is not null
              and s.departed_at is not null
              and s.departed_at > s.arrived_at
              and (extract(epoch from (s.departed_at - greatest(s.arrived_at, s.appt_start))) / 3600.0) >= (%s + 0.25)
              and s.departed_at > now() - interval '14 days' and l.source <> 'relay'
              and l.dispatch_status <> 'cancelled'
              and not exists (
                select 1 from load_expenses e where e.load_id = s.load_id and e.kind = 'detention'
              )
              and not exists (
                select 1 from ai_inbox a
                 where a.proposal_type = 'detention_charge' and a.result_note is distinct from %s
                   and (a.suggestions->>'load_id')::bigint = s.load_id
                   and coalesce((a.suggestions->>'stop_id')::bigint, 0) = s.id
              )
            order by s.departed_at desc, s.id desc
            limit %s""",
        (free_hours, OUTDATED, limit),
    ).fetchall()
    made = 0
    for r in rows:
        dwell = float(r["dwell_hours"])
        excess = max(0.0, dwell - free_hours)
        # round up to 0.25-hr increments
        billable_hours = math.ceil(excess * 4) / 4.0
        suggested_cents = int(round(billable_hours * rate_cents_hr))
        place = ", ".join(x for x in (r["city"], r["state"]) if x) or (r["facility"] or r["stop_kind"])
        desc = f"Detention at {place} ({billable_hours:.2f} hrs past {free_hours:g}h free @ ${rate_cents_hr / 100:.2f}/hr)"
        title = f"Detention claim · {r['ref']} · {place} · ${suggested_cents / 100:,.2f}"
        checks = [
            {"name": "Dwell exceeds free detention window", "ok": True, "detail": f"{dwell:.2f}h on dock ({free_hours:g}h free)"},
            {"name": "No detention expense logged yet", "ok": True, "detail": f"{billable_hours:.2f} billable hrs"},
            {"name": "Customer on load", "ok": r["customer_id"] is not None, "detail": r["customer"] or "unassigned"},
            {"name": "Arrived on time", "ok": not r["came_late"], "detail": "after the appointment: the broker may refuse" if r["came_late"] else "yes"},
            {"name": "Load not invoiced yet", "ok": not r["invoiced"], "detail": "already invoiced: it needs its own invoice" if r["invoiced"] else "it goes on the load's invoice"},
        ]
        suggestions = {
            "load_id": r["load_id"],
            "stop_id": r["stop_id"],
            "load_number": r["ref"],
            "customer_id": r["customer_id"],
            "customer": r["customer"],
            "place": place,
            "dwell_hours": round(dwell, 2),
            "free_hours": free_hours,
            "billable_hours": billable_hours,
            "rate_cents_per_hour": rate_cents_hr,
            "suggested_cents": suggested_cents,
            "description": desc,
        }
        arr: datetime = r["counts_from"].astimezone(CENTRAL)
        dep: datetime = r["departed_at"].astimezone(CENTRAL)
        extracted = {
            "doc_kind": "other",
            "summary": f"Stop dwell was {dwell:.2f} hrs ({arr:%b %d %I:%M %p} → {dep:%b %d %I:%M %p} CT), leaving {billable_hours:.2f} billable detention hrs.",
            "broker": {"name": r["customer"], "mc": None, "email": None, "phone": None},
            "load_number": r["ref"],
            "reference_numbers": None,
            "rate_total": round(suggested_cents / 100.0, 2),
            "line_items": [{"description": desc, "amount": round(suggested_cents / 100.0, 2)}],
            "equipment": None,
            "commodity": None,
            "weight_lbs": None,
            "loaded_miles": None,
            "stops": [],
            "payments": [],
            "evidence": [],
            "uncertain": [],
        }
        conn.execute(
            """insert into ai_inbox (source, kind, doc_kind, title, extracted, checks, suggestions, provider, model, proposal_type)
               values ('system', 'proposal', 'other', %s, %s::jsonb, %s::jsonb, %s::jsonb, 'rules', 'v1', 'detention_charge')
               on conflict do nothing""",
            (title[:300], json.dumps(extracted), json.dumps(checks), json.dumps(suggestions)),
        )
        made += 1
    return made


def _drop_outdated(conn) -> int:
    """Proposals nobody has looked at that no longer fit the load (invoiced by hand, cancelled, another rate, customer or expense).
    They're closed; if the load still needs an invoice, the next step proposes it again with today's numbers."""
    return conn.execute(
        """update ai_inbox a set status = 'rejected', result_note = %s, reviewed_at = now(), updated_at = now() where a.status = 'new' and a.source = 'system' and (
             (a.proposal_type = 'invoice_draft' and not exists (
                select 1 from loads l where l.id = (a.suggestions->>'load_id')::bigint and l.dispatch_status in ('delivered', 'completed') and l.pod_verified
                   and l.revenue_cents = (a.suggestions->>'rate_cents')::bigint and l.customer_id = (a.suggestions->>'customer_id')::bigint and l.entity_id = (a.suggestions->>'entity_id')::bigint
                   and l.revenue_cents + coalesce((select sum(e.amount_cents) from load_expenses e where e.load_id = l.id and e.billable and e.amount_cents > 0), 0) = (a.suggestions->>'total_cents')::bigint
                   and not exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void')))
          or (a.proposal_type = 'detention_charge' and (exists (select 1 from load_expenses e where e.load_id = (a.suggestions->>'load_id')::bigint and e.kind = 'detention')
                or not exists (select 1 from loads l where l.id = (a.suggestions->>'load_id')::bigint and l.dispatch_status <> 'cancelled'))))""", (OUTDATED,)).rowcount


def run(conn, limit: int = 25) -> dict:
    _drop_outdated(conn)
    inv = _propose_invoices(conn, limit)
    det = _propose_detention(conn, limit)
    conn.commit()
    return {"invoice_drafts": inv, "detention_claims": det}
