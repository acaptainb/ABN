-- Broker credit limit: how much a customer may owe us before booking them again deserves a second look. Null means no cap.
-- It only warns; nothing is blocked.
alter table customers
  add column credit_limit_cents bigint check (credit_limit_cents >= 0);

-- Open and overdue money are unpaid balances on invoices that are not void (drafts included). Open loads are delivered or
-- completed loads that no such invoice has picked up yet; they have no invoice balance, so they are counted, not added up.
create or replace function app.broker_exposure(p_customer bigint)
returns table (open_cents bigint, overdue_cents bigint, open_loads bigint) language sql stable as $$
  select coalesce(sum(b.balance_cents), 0)::bigint,
         coalesce(sum(b.balance_cents) filter (where b.days_overdue > 0), 0)::bigint,
         (select count(*) from valid_loads l
           where l.customer_id = p_customer and l.dispatch_status in ('delivered', 'completed')
             and not exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id
                              where il.load_id = l.id and i.status <> 'void'))
    from invoice_balances b
   where b.customer_id = p_customer and b.status <> 'void' and b.balance_cents > 0
$$;

create or replace function app.broker_warn(p_customer bigint, p_add_cents bigint)
returns text language sql stable as $$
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
   where c.id = p_customer and c.credit_limit_cents is not null
$$;

revoke execute on function app.broker_exposure(bigint), app.broker_warn(bigint, bigint) from public;
grant execute on function app.broker_exposure(bigint), app.broker_warn(bigint, bigint) to abn_app, abn_ai;
