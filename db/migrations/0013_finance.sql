-- Phase 2: invoices, customer payments, load expenses, pay types (percent / per load / per mile),
-- load profitability, revenue status (estimated → pending → final), IFTA miles & gallons by state.
set client_min_messages = warning;

-- valid_loads was created before loads gained org/dispatch columns; refresh it so they're visible
create or replace view valid_loads with (security_invoker = true) as
select l.*
  from loads l
  join entities e on e.id = l.entity_id
  left join import_batches b on b.id = l.batch_id
 where l.status <> 'canceled_unpaid'
   and (l.status <> 'tonu' or e.tonu_enabled)
   and b.voided_at is null
   and not exists (select 1 from loads c where c.corrects_id = l.id);

-- ───────────── pay types ─────────────
alter table pay_tiers
  add column basis text not null default 'percent' check (basis in ('percent','per_load','per_mile')),
  add column rate_cents numeric(12,2);          -- per_load: cents per load · per_mile: cents per loaded mile
alter table pay_tiers alter column percent drop not null;
alter table pay_tiers add constraint pay_tiers_amount check (
  (basis = 'percent' and percent is not null) or (basis <> 'percent' and rate_cents is not null));
alter table person_pay_overrides
  add column basis text not null default 'percent' check (basis in ('percent','per_load','per_mile')),
  add column rate_cents numeric(12,2);
alter table person_pay_overrides alter column percent drop not null;
alter table person_pay_overrides add constraint overrides_amount check (
  (basis = 'percent' and percent is not null) or (basis <> 'percent' and rate_cents is not null));

-- Pay terms in force for a person on a date: dated override first, else their tier
create or replace function app.pay_terms(p_person bigint, p_date date, p_tier bigint)
returns table (basis text, percent numeric, rate_cents numeric)
language sql stable as $$
  select * from (
    select o.basis, o.percent, o.rate_cents from person_pay_overrides o
     where o.person_id = p_person and p_date between o.start_date and coalesce(o.end_date, 'infinity')
     order by o.start_date desc limit 1) x
  union all
  select t.basis, t.percent, t.rate_cents from pay_tiers t
   where t.id = p_tier and not exists (select 1 from person_pay_overrides o
     where o.person_id = p_person and p_date between o.start_date and coalesce(o.end_date, 'infinity'))
$$;

create or replace function app.pay_for_load(p_person bigint, p_date date, p_tier bigint, p_revenue bigint, p_miles numeric)
returns bigint language sql stable as $$
  select coalesce(round(case t.basis
            when 'percent' then p_revenue * t.percent / 100
            when 'per_load' then t.rate_cents
            when 'per_mile' then coalesce(p_miles, 0) * t.rate_cents end)::bigint, 0)
    from app.pay_terms(p_person, p_date, p_tier) t
$$;

-- Pay per load by the rules, now for every pay type. Owner teams are paid once (split later).
create or replace view load_pay with (security_invoker = true) as
select l.id as load_id, l.truck_id, l.entity_id, l.pu_date, l.revenue_cents,
       coalesce(sum(case when p.role = 'driver' then app.pay_percent(a.person_id, l.pu_date, a.pay_tier_id) end), 0) as driver_pct,
       coalesce(max(case when p.role = 'owner'  then app.pay_percent(a.person_id, l.pu_date, a.pay_tier_id) end), 0) as owner_pct,
       count(a.id) as people_on_truck,
       coalesce(sum(case when p.role = 'driver' then app.pay_for_load(a.person_id, l.pu_date, a.pay_tier_id, l.revenue_cents, l.loaded_miles) end), 0)::bigint as driver_pay_cents,
       coalesce(max(case when p.role = 'owner' then app.pay_for_load(a.person_id, l.pu_date, a.pay_tier_id, l.revenue_cents, l.loaded_miles) end), 0)::bigint as owner_pay_cents
  from valid_loads l
  left join truck_assignments a on a.truck_id = l.truck_id
        and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')
  left join people p on p.id = a.person_id
 group by l.id, l.truck_id, l.entity_id, l.pu_date, l.revenue_cents;

-- Truck P&L now uses pay for every pay type (percent, per load, per mile)
create or replace view truck_month_pnl with (security_invoker = true) as
with rev as (
  select l.truck_id, app.month_of(l.pu_date) as month,
         sum(l.revenue_cents) as gross_cents,
         sum(lp.owner_pay_cents)::bigint as owner_pay_cents,
         sum(lp.driver_pay_cents)::bigint as driver_pay_cents,
         sum(l.loaded_miles) as loaded_miles,
         count(*) as load_count,
         count(*) filter (where lp.people_on_truck = 0) as loads_without_driver
    from valid_loads l join load_pay lp on lp.load_id = l.id
   where l.truck_id is not null
   group by 1, 2
), fuel as (
  select f.truck_id, app.month_of((f.ts at time zone 'America/Chicago')::date) as month,
         sum(f.amount_cents) filter (where f.product in ('diesel','def','reefer')) as fuel_cents,
         sum(f.amount_cents) filter (where f.product not in ('diesel','def','reefer')) as card_other_cents,
         sum(f.gallons) filter (where f.product = 'diesel') as diesel_gallons
    from fuel_tx f left join import_batches b on b.id = f.batch_id
   where f.truck_id is not null and b.voided_at is null
   group by 1, 2
), bank as (
  select t.truck_id, app.month_of(t.posted_date) as month,
         sum(-t.amount_cents) filter (where c.pnl_bucket = 'fuel') as fuel_cents,
         sum(-t.amount_cents) filter (where c.pnl_bucket = 'truck_payment') as truck_payment_cents,
         sum(-t.amount_cents) filter (where c.pnl_bucket = 'insurance') as insurance_cents,
         sum(-t.amount_cents) filter (where c.pnl_bucket = 'repairs') as repairs_cents,
         sum(-t.amount_cents) filter (where c.pnl_bucket = 'trailer') as trailer_cents,
         sum(-t.amount_cents) filter (where c.pnl_bucket = 'tolls_eld_other') as tolls_eld_other_cents
    from bank_tx t
    join categories c on c.id = t.category_id and c.kind = 'cost'
    left join import_batches b on b.id = t.batch_id
   where t.truck_id is not null and not t.is_personal and b.voided_at is null
   group by 1, 2
), recovered as (
  select s.truck_id, app.month_of(s.period_end) as month, sum(sl.amount_cents) as recovered_cents
    from settlements s join settlement_lines sl on sl.settlement_id = s.id and sl.type = 'deduction'
    join people p on p.id = s.person_id and p.role = 'owner'
   where s.status in ('approved','paid') and coalesce(sl.confirm_state, 'confirmed') = 'confirmed'
   group by 1, 2
), eld as (
  select truck_id, app.month_of(period_start) as month, sum(miles) as eld_miles
    from eld_miles group by 1, 2
), keys as (
  select truck_id, month from rev union select truck_id, month from fuel
  union select truck_id, month from bank union select truck_id, month from recovered
  union select truck_id, month from eld
), base as (
  select k.truck_id, k.month, tr.unit_no, tr.entity_id, tr.ownership,
         coalesce(r.gross_cents, 0) as gross_cents,
         coalesce(r.owner_pay_cents, 0) as owner_pay_cents,
         coalesce(r.driver_pay_cents, 0) as driver_pay_cents,
         coalesce(f.fuel_cents, 0) + coalesce(b.fuel_cents, 0) as fuel_cents,
         coalesce(b.truck_payment_cents, 0) as truck_payment_cents,
         coalesce(b.insurance_cents, 0) as insurance_cents,
         coalesce(b.repairs_cents, 0) as repairs_cents,
         coalesce(b.trailer_cents, 0) as trailer_cents,
         coalesce(b.tolls_eld_other_cents, 0) + coalesce(f.card_other_cents, 0) as other_cents,
         coalesce(rc.recovered_cents, 0) as recovered_cents,
         e.eld_miles, r.loaded_miles, f.diesel_gallons,
         coalesce(r.load_count, 0) as load_count,
         coalesce(r.loads_without_driver, 0) as loads_without_driver
    from keys k
    join trucks tr on tr.id = k.truck_id
    left join rev r on r.truck_id = k.truck_id and r.month = k.month
    left join fuel f on f.truck_id = k.truck_id and f.month = k.month
    left join bank b on b.truck_id = k.truck_id and b.month = k.month
    left join recovered rc on rc.truck_id = k.truck_id and rc.month = k.month
    left join eld e on e.truck_id = k.truck_id and e.month = k.month
)
select base.*,
       gross_cents - owner_pay_cents - driver_pay_cents as company_revenue_cents,
       fuel_cents + truck_payment_cents + insurance_cents + repairs_cents + trailer_cents + other_cents as company_costs_cents,
       gross_cents - owner_pay_cents - driver_pay_cents
         - (fuel_cents + truck_payment_cents + insurance_cents + repairs_cents + trailer_cents + other_cents)
         + recovered_cents as truck_net_cents,
       coalesce(eld_miles, loaded_miles) as miles,
       case when diesel_gallons > 0 and eld_miles > 0 then round(eld_miles / diesel_gallons, 2) end as mpg,
       case when loaded_miles > 0 and eld_miles > 0 then round(100 * loaded_miles / eld_miles, 1) end as loaded_pct
  from base;


-- ───────────── load expenses (lumper, tolls, scale, detention paid, repairs on the road…) ─────────────
create table load_expenses (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  load_id       bigint not null references loads on delete cascade,
  kind          text not null check (kind in ('lumper','tolls','scale','detention','layover','parking','repair','permit','other')),
  amount_cents  bigint not null check (amount_cents >= 0),
  paid_by       text not null default 'company' check (paid_by in ('company','driver')),
  billable      boolean not null default false,   -- bill to the customer on the invoice
  reimburse     boolean not null default false,   -- driver paid it; add to their settlement
  document_id   bigint references documents,
  note          text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
alter table bank_tx add column load_id bigint references loads;

-- ───────────── invoices + payments ─────────────
create table invoices (
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs default app.org_id(),
  entity_id      bigint not null references entities,
  customer_id    bigint not null references customers,
  invoice_number text not null,
  issue_date     date not null default current_date,
  due_date       date not null,
  status         text not null default 'draft' check (status in ('draft','sent','void')),   -- paid/partial derived from payments
  notes          text,
  sent_at        timestamptz,
  void_reason    text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, invoice_number)
);
create table invoice_lines (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  invoice_id   bigint not null references invoices on delete cascade,
  load_id      bigint references loads,
  load_expense_id bigint references load_expenses,
  description  text not null,
  amount_cents bigint not null,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create table customer_payments (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  customer_id  bigint not null references customers,
  received_on  date not null,
  amount_cents bigint not null check (amount_cents > 0),
  method       text,                 -- ACH, check #, factoring, Zelle…
  reference    text,
  bank_tx_id   bigint references bank_tx,
  notes        text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create table payment_allocations (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  payment_id   bigint not null references customer_payments on delete cascade,
  invoice_id   bigint not null references invoices,
  amount_cents bigint not null check (amount_cents > 0),
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

-- One load can only be on one live invoice
create or replace function app.check_load_invoiced() returns trigger language plpgsql as $$
begin
  if new.load_id is not null and exists (
      select 1 from invoice_lines il join invoices i on i.id = il.invoice_id
       where il.load_id = new.load_id and il.id <> coalesce(new.id, -1) and i.status <> 'void'
         and il.invoice_id <> new.invoice_id) then
    raise exception 'Load is already on another invoice';
  end if;
  return new;
end $$;
create trigger invoice_lines_one_invoice before insert or update on invoice_lines for each row execute function app.check_load_invoiced();

-- Can't over-apply a payment
create or replace function app.check_allocation() returns trigger language plpgsql as $$
begin
  if (select coalesce(sum(amount_cents), 0) from payment_allocations where payment_id = new.payment_id and id <> coalesce(new.id, -1)) + new.amount_cents
     > (select amount_cents from customer_payments where id = new.payment_id) then
    raise exception 'That is more than the payment amount';
  end if;
  return new;
end $$;
create trigger payment_allocations_check before insert or update on payment_allocations for each row execute function app.check_allocation();

create or replace view invoice_balances with (security_invoker = true) as
select i.id invoice_id, i.org_id, i.entity_id, i.customer_id, i.invoice_number, i.issue_date, i.due_date, i.status,
       coalesce((select sum(amount_cents) from invoice_lines where invoice_id = i.id), 0)::bigint total_cents,
       coalesce((select sum(amount_cents) from payment_allocations where invoice_id = i.id), 0)::bigint paid_cents,
       coalesce((select sum(amount_cents) from invoice_lines where invoice_id = i.id), 0)
         - coalesce((select sum(amount_cents) from payment_allocations where invoice_id = i.id), 0) as balance_cents,
       greatest(current_date - i.due_date, 0) days_overdue,
       case when i.status = 'void' then 'void'
            when i.status = 'draft' then 'draft'
            when coalesce((select sum(amount_cents) from payment_allocations where invoice_id = i.id), 0)
               >= coalesce((select sum(amount_cents) from invoice_lines where invoice_id = i.id), 0) then 'paid'
            when coalesce((select sum(amount_cents) from payment_allocations where invoice_id = i.id), 0) > 0 then 'partial'
            when current_date > i.due_date then 'overdue'
            else 'sent' end display_status
  from invoices i;

-- Revenue status per load: estimated (not delivered) → pending (delivered/invoiced, unpaid) → final (paid)
create or replace view load_revenue_status with (security_invoker = true) as
select l.id load_id,
       case when l.status like 'canceled%' and l.revenue_cents = 0 then 'none'
            when exists (select 1 from invoice_lines il join invoice_balances b on b.invoice_id = il.invoice_id
                          where il.load_id = l.id and b.display_status = 'paid') then 'final'
            when l.source = 'relay' and l.rate_verified and l.invoice_ref is not null then 'final'
            when l.dispatch_status in ('delivered','completed') or l.batch_id is not null then 'pending'
            else 'estimated' end as revenue_status,
       (select il.invoice_id from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void' limit 1) invoice_id
  from loads l;

-- Profit per load: revenue − pay by the rules − load expenses − fuel share (truck's monthly fuel × load miles share)
create or replace view load_profit with (security_invoker = true) as
with fuel as (
  select truck_id, month, fuel_cents, coalesce(nullif(loaded_miles, 0), miles) miles from truck_month_pnl
)
select l.id load_id, l.entity_id, l.truck_id, l.person_id, l.customer_id, l.pu_date, app.month_of(l.pu_date) as month,
       coalesce(l.load_number, l.trip_id) load_number, l.origin_city, l.origin_state, l.dest_city, l.dest_state,
       l.loaded_miles, l.revenue_cents,
       lp.driver_pay_cents + lp.owner_pay_cents as pay_cents,
       coalesce((select sum(amount_cents) from load_expenses e where e.load_id = l.id and e.paid_by = 'company'), 0)::bigint
         + coalesce((select sum(-amount_cents) from bank_tx b where b.load_id = l.id and b.amount_cents < 0), 0)::bigint as expense_cents,
       coalesce(round(f.fuel_cents * l.loaded_miles / nullif(f.miles, 0)), 0)::bigint as fuel_share_cents,
       rs.revenue_status
  from valid_loads l
  join load_pay lp on lp.load_id = l.id
  left join fuel f on f.truck_id = l.truck_id and f.month = app.month_of(l.pu_date)
  left join load_revenue_status rs on rs.load_id = l.id;

-- IFTA: miles by state (ELD) and diesel gallons bought by state (fuel cards), per quarter. No tax math (CPA does that).
create or replace view ifta_by_state with (security_invoker = true) as
with miles as (
  select date_trunc('quarter', period_start)::date quarter, state, sum(miles) miles from eld_miles group by 1, 2
), gallons as (
  select date_trunc('quarter', (ts at time zone 'America/Chicago'))::date quarter, upper(state) state, sum(gallons) gallons
    from fuel_tx where product = 'diesel' and state is not null group by 1, 2
), keys as (select quarter, state from miles union select quarter, state from gallons)
select k.quarter, k.state, coalesce(m.miles, 0) miles, coalesce(g.gallons, 0) gallons
  from keys k left join miles m using (quarter, state) left join gallons g using (quarter, state);

-- ───────────── security ─────────────
select app.secure('load_expenses',       '{dispatch.view,finance.view,settlements.view}', '{dispatch.edit,finance.edit}');
select app.secure('invoices',            '{finance.view}', '{finance.edit,finance.create}');
select app.secure('invoice_lines',       '{finance.view}', '{finance.edit,finance.create}');
select app.secure('customer_payments',   '{finance.view}', '{finance.edit,finance.create}');
select app.secure('payment_allocations', '{finance.view}', '{finance.edit,finance.create}');
grant select, insert, update, delete on load_expenses, invoices, invoice_lines, customer_payments, payment_allocations to abn_app;
do $$
declare t text;
begin
  foreach t in array array['load_expenses','invoices','invoice_lines','customer_payments','payment_allocations'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function app.touch()', t, t);
    execute format('create trigger %I_audit after insert or update or delete on %I for each row execute function app.audit()', t, t);
  end loop;
end $$;
create trigger load_expenses_same_org before insert or update on load_expenses for each row execute function app.check_org_refs('load_id:loads','document_id:documents');
create trigger invoices_same_org before insert or update on invoices for each row execute function app.check_org_refs('entity_id:entities','customer_id:customers');
create trigger invoice_lines_same_org before insert or update on invoice_lines for each row execute function app.check_org_refs('invoice_id:invoices','load_id:loads','load_expense_id:load_expenses');
create trigger customer_payments_same_org before insert or update on customer_payments for each row execute function app.check_org_refs('customer_id:customers','bank_tx_id:bank_tx');
create trigger payment_allocations_same_org before insert or update on payment_allocations for each row execute function app.check_org_refs('payment_id:customer_payments','invoice_id:invoices');
grant select on invoice_balances, load_revenue_status, load_profit, ifta_by_state, load_pay to abn_app;
grant execute on all functions in schema app to abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;
