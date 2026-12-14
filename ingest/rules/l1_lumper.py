"""L1 — lumper money that isn't coming back: a day after delivery the receipt is missing, it isn't on an invoice, or nobody recorded it."""
from .base import Alert, RuleContext

CODE = "L1"


def detect(rows: list[dict], params: dict) -> list[Alert]:
    """rows: key, load_id, ref, truck_id, entity_id, person_id, day, amount_cents, has_receipt, invoiced, recorded."""
    out = []
    for r in rows:
        if not r["recorded"]:
            what, why = "unrecorded", "there is a lumper receipt, but no lumper cost on the load"
        else:
            gaps = [g for g, ok in (("no receipt", r["has_receipt"]), ("not on an invoice", r["invoiced"])) if not ok]
            if not gaps:
                continue
            what, why = "+".join(g.split()[0] for g in gaps), " and ".join(gaps)
        amount = f" {r['amount_cents'] / 100:,.2f}" if r["amount_cents"] else ""
        out.append(Alert(CODE, f"{r['key']}:{what}", f"Load {r['ref']}: lumper{amount} — {why}", truck_id=r["truck_id"], person_id=r["person_id"], entity_id=r["entity_id"],
                         amount_cents=r["amount_cents"], period_start=r["day"], evidence={"load_id": r["load_id"], "rows": [{"load": r["ref"], "amount_cents": r["amount_cents"],
                                                                                          "receipt": r["has_receipt"], "invoiced": r["invoiced"]}]}))
    return out


def load(ctx: RuleContext, params: dict) -> list[dict]:
    """Waits the set hours after both the delivery and the moment the cost was entered, so paperwork still on its way isn't reported."""
    return ctx.q("""
        with l as (select ld.id load_id, coalesce(ld.load_number, ld.trip_id) ref, ld.truck_id, ld.entity_id, ld.person_id, coalesce(ld.del_date, ld.pu_date) as day,
                          coalesce(ld.delivered_at, (coalesce(ld.del_date, ld.pu_date) + 1)::timestamptz) done_at,
                          exists (select 1 from documents d where d.load_id = ld.id and d.doc_type = 'lumper' and not d.archived) paper
                     from valid_loads ld where coalesce(ld.del_date, ld.pu_date) between %(start)s and %(end)s and ld.dispatch_status in ('delivered','completed'))
        select 'e' || e.id as key, l.load_id, l.ref, l.truck_id, l.entity_id, l.person_id, l.day, e.amount_cents, (e.document_id is not null or l.paper) has_receipt,
               exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_expense_id = e.id and i.status <> 'void') invoiced, true recorded
          from l join load_expenses e on e.load_id = l.load_id and e.kind = 'lumper' and e.billable
         where greatest(l.done_at, coalesce(e.created_at, l.done_at)) < now() - make_interval(hours => %(hours)s::int)
        union all
        select 'd' || min(d.id), l.load_id, l.ref, l.truck_id, l.entity_id, l.person_id, l.day, null, true, false, false
          from l join documents d on d.load_id = l.load_id and d.doc_type = 'lumper' and not d.archived
         where not exists (select 1 from load_expenses e where e.load_id = l.load_id and e.kind = 'lumper')
         group by l.load_id, l.ref, l.truck_id, l.entity_id, l.person_id, l.day, l.done_at
        having greatest(l.done_at, min(d.created_at)) < now() - make_interval(hours => %(hours)s::int)""", {"hours": int(params.get("hours", 24))})
