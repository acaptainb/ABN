-- Speed: invoice balances computed with one pass of sums instead of repeated per-invoice subqueries.
create or replace view invoice_balances with (security_invoker = true) as
with lines as (select invoice_id, sum(amount_cents) total from invoice_lines group by 1),
     paid as (select invoice_id, sum(amount_cents) paid from payment_allocations group by 1)
select i.id invoice_id, i.org_id, i.entity_id, i.customer_id, i.invoice_number, i.issue_date, i.due_date, i.status,
       coalesce(l.total, 0)::bigint total_cents,
       coalesce(p.paid, 0)::bigint paid_cents,
       coalesce(l.total, 0) - coalesce(p.paid, 0) as balance_cents,
       greatest(current_date - i.due_date, 0) days_overdue,
       case when i.status = 'void' then 'void'
            when i.status = 'draft' then 'draft'
            when coalesce(p.paid, 0) >= coalesce(l.total, 0) then 'paid'
            when coalesce(p.paid, 0) > 0 then 'partial'
            when current_date > i.due_date then 'overdue'
            else 'sent' end display_status
  from invoices i left join lines l on l.invoice_id = i.id left join paid p on p.invoice_id = i.id;
