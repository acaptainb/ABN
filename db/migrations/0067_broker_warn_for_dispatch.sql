-- Dispatchers cannot read invoices, so the warning saw their open balance as zero. It also added a load's rate again
-- when that load was already on an unpaid invoice, and it added cancelled loads. The sentence is still only a warning.
create or replace function app.broker_warn(p_customer bigint, p_add_cents bigint)
returns text language sql stable security definer set search_path = public as $$
  select case
           when e.open_cents + coalesce(p_add_cents, 0) > c.credit_limit_cents then
             format('%s would be at %s, over the %s credit limit%s.', c.name,
                    to_char((e.open_cents + coalesce(p_add_cents, 0)) / 100.0, 'FM$999,999,999,990.00'),
                    to_char(c.credit_limit_cents / 100.0, 'FM$999,999,999,990.00'),
                    case when e.overdue_cents > 0
                         then ', and ' || to_char(e.overdue_cents / 100.0, 'FM$999,999,999,990.00') || ' is already past due' else '' end)
           when e.overdue_cents > 0 then
             format('%s has %s past due.', c.name, to_char(e.overdue_cents / 100.0, 'FM$999,999,999,990.00'))
         end
    from customers c cross join lateral app.broker_exposure(c.id) e
   where c.id = p_customer and c.org_id = app.org_id() and c.credit_limit_cents is not null
$$;

-- What this load would add: nothing if it is cancelled or already on an invoice that is not void.
create or replace function app.broker_warn_for_load(p_load bigint)
returns text language sql stable security definer set search_path = public as $$
  select app.broker_warn(l.customer_id, case
           when l.dispatch_status = 'cancelled' or l.status in ('tonu', 'canceled_paid', 'canceled_unpaid') then 0
           when exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id
                         where il.load_id = l.id and i.status <> 'void') then 0
           else l.revenue_cents end)
    from loads l
   where l.id = p_load and l.org_id = app.org_id()
$$;

revoke execute on function app.broker_warn(bigint, bigint), app.broker_warn_for_load(bigint) from public;
grant execute on function app.broker_warn(bigint, bigint), app.broker_warn_for_load(bigint) to abn_app, abn_ai;
