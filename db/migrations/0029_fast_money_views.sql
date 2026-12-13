-- Money views stay fast with years of data. Same numbers, same columns; only the way they are worked out changes.
--   Before: one month of P&L took 12–24 s with 21,000 loads, because every load was compared with every pay record
--   and all years were added up before the month was picked.
--   Now: pay is worked out load by load (app.payees, app.pay_parts), and a month or a truck is picked first.

-- Who is paid for a load: the people assigned to its truck that day; a fill-in driver named on the load replaces the regular one.
create or replace function app.payees(p_truck bigint, p_person bigint, p_date date)
returns table (person_id bigint, role text, seat text, pay_tier_id bigint, is_fill_in boolean)
language sql stable as $$
  select a.person_id, p.role, a.seat, a.pay_tier_id, false
    from truck_assignments a join people p on p.id = a.person_id
   where a.truck_id = p_truck and p_date between a.start_date and coalesce(a.end_date, 'infinity')
     and (p.role <> 'driver' or not exists (
           select 1 from people f where f.id = p_person and f.role = 'driver'
              and not exists (select 1 from truck_assignments x where x.truck_id = p_truck and x.person_id = p_person
                                 and p_date between x.start_date and coalesce(x.end_date, 'infinity'))))
  union all
  select f.id, 'driver', 'solo',
         (select a.pay_tier_id from truck_assignments a where a.person_id = f.id and a.start_date <= p_date
           order by (p_date <= coalesce(a.end_date, 'infinity')) desc, a.start_date desc limit 1), true
    from people f
   where f.id = p_person and f.role = 'driver' and p_date is not null
     and not exists (select 1 from truck_assignments x where x.truck_id = p_truck and x.person_id = p_person
                        and p_date between x.start_date and coalesce(x.end_date, 'infinity'))
$$;

-- What they are paid: always exactly one row.
create or replace function app.pay_parts(p_truck bigint, p_person bigint, p_date date, p_revenue bigint, p_miles numeric)
returns table (driver_pct numeric, owner_pct numeric, people_on_truck bigint, driver_pay_cents bigint, owner_pay_cents bigint, has_fill_in boolean)
language sql stable as $$
  select coalesce(sum(app.pay_percent(a.person_id, p_date, a.pay_tier_id)) filter (where a.role = 'driver'), 0),
         coalesce(max(app.pay_percent(a.person_id, p_date, a.pay_tier_id)) filter (where a.role = 'owner'), 0),
         count(a.person_id) filter (where exists (select 1 from app.pay_terms(a.person_id, p_date, a.pay_tier_id))),
         coalesce(sum(app.pay_for_load(a.person_id, p_date, a.pay_tier_id, p_revenue, p_miles)) filter (where a.role = 'driver'), 0)::bigint,
         coalesce(max(app.pay_for_load(a.person_id, p_date, a.pay_tier_id, p_revenue, p_miles)) filter (where a.role = 'owner'), 0)::bigint,
         coalesce(bool_or(a.is_fill_in), false)
    from app.payees(p_truck, p_person, p_date) a
$$;
revoke execute on all functions in schema app from public;
grant execute on function app.payees(bigint, bigint, date), app.pay_parts(bigint, bigint, date, bigint, numeric) to abn_app, abn_ai;

create or replace view load_payees with (security_invoker = true) as
select l.id load_id, a.person_id, a.role, a.seat, a.pay_tier_id, a.is_fill_in
  from loads l cross join lateral app.payees(l.truck_id, l.person_id, l.pu_date) a;

create or replace view load_pay with (security_invoker = true) as
select l.id as load_id, l.truck_id, l.entity_id, l.pu_date, l.revenue_cents,
       x.driver_pct, x.owner_pct, x.people_on_truck, x.driver_pay_cents, x.owner_pay_cents, x.has_fill_in
  from valid_loads l cross join lateral app.pay_parts(l.truck_id, l.person_id, l.pu_date, l.revenue_cents, l.loaded_miles) x;

-- Every truck and month with any activity, without working out the money.
create view truck_months with (security_invoker = true) as
select truck_id, app.month_of(pu_date) as month from valid_loads where truck_id is not null
union
select f.truck_id, app.month_of((f.ts at time zone 'America/Chicago')::date)
  from fuel_tx f left join import_batches b on b.id = f.batch_id where f.truck_id is not null and b.voided_at is null
union
select t.truck_id, app.month_of(t.posted_date)
  from bank_tx_lines t join categories c on c.id = t.category_id and c.kind = 'cost' left join import_batches b on b.id = t.batch_id
 where t.truck_id is not null and not t.is_personal and b.voided_at is null
union
select s.truck_id, app.month_of(s.period_end)
  from settlements s join settlement_lines sl on sl.settlement_id = s.id and sl.type = 'deduction'
  join people p on p.id = s.person_id and p.role = 'owner'
  left join recurring_costs rc on rc.id = sl.recurring_cost_id
 where s.status in ('approved','paid') and coalesce(sl.confirm_state, 'confirmed') = 'confirmed' and sl.origin is null and rc.target_cap_cents is null
union
select m.truck_id, app.month_of(m.period_start) from eld_miles m left join import_batches b on b.id = m.batch_id where b.voided_at is null;

-- Only a truck's monthly fuel and the miles it is shared over (load_profit doesn't need the rest of the P&L).
create view truck_month_fuel with (security_invoker = true) as
with ca as (
  select f.truck_id, app.month_of((f.ts at time zone 'America/Chicago')::date) as month, sum(f.amount_cents) cents
    from fuel_tx f left join import_batches b on b.id = f.batch_id
   where f.truck_id is not null and b.voided_at is null and f.product in ('diesel','def','reefer') group by 1, 2
), bk as (
  select t.truck_id, app.month_of(t.posted_date) as month, sum(-t.amount_cents) cents
    from bank_tx_lines t join categories c on c.id = t.category_id and c.kind = 'cost' and c.pnl_bucket = 'fuel' left join import_batches b on b.id = t.batch_id
   where t.truck_id is not null and not t.is_personal and b.voided_at is null group by 1, 2
), mi as (
  select truck_id, app.month_of(pu_date) as month, sum(loaded_miles) miles from valid_loads where truck_id is not null group by 1, 2
), el as (
  select m.truck_id, app.month_of(m.period_start) as month, sum(m.miles) miles from eld_miles m left join import_batches b on b.id = m.batch_id where b.voided_at is null group by 1, 2
)
select truck_id, month, (coalesce(ca.cents, 0) + coalesce(bk.cents, 0))::bigint fuel_cents, coalesce(nullif(mi.miles, 0), el.miles, mi.miles) miles
  from ca full join bk using (truck_id, month) full join mi using (truck_id, month) full join el using (truck_id, month);
grant select on truck_months, truck_month_fuel to abn_app, abn_ai;

create or replace view truck_month_pnl with (security_invoker = true) as
with rev as (
  select l.truck_id, app.month_of(l.pu_date) as month,
         sum(l.revenue_cents) as gross_cents,
         sum(lp.owner_pay_cents) as owner_pay_cents,
         sum(lp.driver_pay_cents) as driver_pay_cents,
         sum(l.loaded_miles) as loaded_miles,
         count(*) as load_count,
         count(*) filter (where lp.people_on_truck = 0) as loads_without_driver
    from valid_loads l cross join lateral app.pay_parts(l.truck_id, l.person_id, l.pu_date, l.revenue_cents, l.loaded_miles) lp
   where l.truck_id is not null
   group by 1, 2
), fuel as (
  select f.truck_id, app.month_of((f.ts at time zone 'America/Chicago')::date) as month,
         sum(f.amount_cents) filter (where f.product in ('diesel','def','reefer')) as fuel_cents,
         sum(f.amount_cents) filter (where f.product not in ('diesel','def','reefer')) as card_other_cents,
         sum(f.tractor_gal) as diesel_gallons          -- tractor tank only: reefer fuel and DEF don't move the truck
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
    from bank_tx_lines t
    join categories c on c.id = t.category_id and c.kind = 'cost'
    left join import_batches b on b.id = t.batch_id
   where t.truck_id is not null and not t.is_personal and b.voided_at is null
   group by 1, 2
), recovered as (
  -- A split owner team has the full deduction on both settlements but each net is halved, so count half of each.
  -- Escrow is money held for the owner, and a carryover was already counted when it was first deducted.
  select s.truck_id, app.month_of(s.period_end) as month,
         sum(case when s.team_split then sl.amount_cents / 2.0 else sl.amount_cents end) as recovered_cents
    from settlements s join settlement_lines sl on sl.settlement_id = s.id and sl.type = 'deduction'
    join people p on p.id = s.person_id and p.role = 'owner'
    left join recurring_costs rc on rc.id = sl.recurring_cost_id
   where s.status in ('approved','paid') and coalesce(sl.confirm_state, 'confirmed') = 'confirmed'
     and sl.origin is null and rc.target_cap_cents is null
   group by 1, 2
), eld as (
  select m.truck_id, app.month_of(m.period_start) as month, sum(m.miles) as eld_miles
    from eld_miles m left join import_batches b on b.id = m.batch_id where b.voided_at is null group by 1, 2
), base as (
  select k.truck_id, k.month, tr.unit_no, tr.entity_id, tr.ownership,
         coalesce(r.gross_cents, 0)::bigint as gross_cents,
         coalesce(r.owner_pay_cents, 0)::bigint as owner_pay_cents,
         coalesce(r.driver_pay_cents, 0)::bigint as driver_pay_cents,
         (coalesce(f.fuel_cents, 0) + coalesce(b.fuel_cents, 0))::bigint as fuel_cents,
         coalesce(b.truck_payment_cents, 0)::bigint as truck_payment_cents,
         coalesce(b.insurance_cents, 0)::bigint as insurance_cents,
         coalesce(b.repairs_cents, 0)::bigint as repairs_cents,
         coalesce(b.trailer_cents, 0)::bigint as trailer_cents,
         (coalesce(b.tolls_eld_other_cents, 0) + coalesce(f.card_other_cents, 0))::bigint as other_cents,
         round(coalesce(rc.recovered_cents, 0))::bigint as recovered_cents,
         e.eld_miles, r.loaded_miles, f.diesel_gallons,
         coalesce(r.load_count, 0) as load_count,
         coalesce(r.loads_without_driver, 0) as loads_without_driver
    from truck_months k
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

create or replace view entity_month_pnl with (security_invoker = true) as
with t as not materialized (
  select entity_id, month,
         sum(gross_cents) gross_cents, sum(owner_pay_cents) owner_pay_cents, sum(driver_pay_cents) driver_pay_cents,
         sum(fuel_cents) fuel_cents, sum(truck_payment_cents) truck_payment_cents, sum(insurance_cents) insurance_cents,
         sum(repairs_cents) repairs_cents, sum(trailer_cents) trailer_cents, sum(other_cents) other_cents,
         sum(recovered_cents) recovered_cents, sum(truck_net_cents) truck_net_cents,
         sum(miles) miles, sum(load_count) load_count
    from truck_month_pnl group by 1, 2
), keys as (select tr.entity_id, m.month from truck_months m join trucks tr on tr.id = m.truck_id union select entity_id, month from month_overhead where entity_id is not null)
select k.entity_id, k.month,
       coalesce(t.gross_cents,0)::bigint gross_cents, coalesce(t.owner_pay_cents,0)::bigint owner_pay_cents,
       coalesce(t.driver_pay_cents,0)::bigint driver_pay_cents, coalesce(t.fuel_cents,0)::bigint fuel_cents,
       coalesce(t.truck_payment_cents,0)::bigint truck_payment_cents, coalesce(t.insurance_cents,0)::bigint insurance_cents,
       coalesce(t.repairs_cents,0)::bigint repairs_cents, coalesce(t.trailer_cents,0)::bigint trailer_cents,
       coalesce(t.other_cents,0)::bigint other_cents, coalesce(t.recovered_cents,0)::bigint recovered_cents,
       coalesce(o.overhead_cents,0)::bigint overhead_cents,
       (coalesce(t.truck_net_cents,0) - coalesce(o.overhead_cents,0))::bigint as net_cents,
       t.miles, coalesce(t.load_count,0)::bigint load_count
  from keys k
  left join t on t.entity_id = k.entity_id and t.month = k.month
  left join month_overhead o on o.entity_id = k.entity_id and o.month = k.month;

create or replace view owner_recovery with (security_invoker = true) as
with months as (select distinct month from truck_months),
expected as (
  select rc.truck_id, m.month, sum(app.monthly_equiv(rc.amount_cents, rc.frequency, rc.start_date, m.month)) as expected_cents
    from recurring_costs rc
    join months m on rc.start_date <= (m.month + interval '1 month' - interval '1 day')::date
                 and coalesce(rc.end_date, 'infinity') >= m.month
   where rc.charge_to = 'owner' and rc.target_cap_cents is null     -- escrow is a deposit, not a cost we paid for them
   group by 1, 2
), x as (
  select p.truck_id, p.unit_no, p.entity_id, p.month, p.recovered_cents, p.fuel_cents,
         p.fuel_cents + p.truck_payment_cents + p.insurance_cents + p.trailer_cents + p.other_cents as paid,
         coalesce(e.expected_cents, 0)::bigint as expected
    from truck_month_pnl p left join expected e on e.truck_id = p.truck_id and e.month = p.month
   where p.ownership = 'owner_op'
)
select truck_id, unit_no, entity_id, month, paid as paid_chargeable_cents, expected as expected_recurring_cents, recovered_cents,
       greatest(paid, fuel_cents + expected) - recovered_cents as short_cents,
       case when greatest(paid, fuel_cents + expected) > 0
            then round(100.0 * recovered_cents / greatest(paid, fuel_cents + expected), 1) end as recovery_pct
  from x;

create or replace view load_profit with (security_invoker = true) as
with fuel as (
  select truck_id, month, fuel_cents, miles from truck_month_fuel
), bank as (
  select load_id, sum(-amount_cents) cents from bank_tx_lines where load_id is not null and amount_cents < 0 group by 1
)
select l.id load_id, l.entity_id, l.truck_id, l.person_id, l.customer_id, l.pu_date, app.month_of(l.pu_date) as month,
       coalesce(l.load_number, l.trip_id) load_number, l.origin_city, l.origin_state, l.dest_city, l.dest_state,
       l.loaded_miles, l.revenue_cents,
       lp.driver_pay_cents + lp.owner_pay_cents as pay_cents,
       (coalesce((select sum(amount_cents) from load_expenses e where e.load_id = l.id and e.paid_by = 'company'), 0)
         + coalesce(b.cents, 0))::bigint as expense_cents,
       coalesce(round(f.fuel_cents * l.loaded_miles / nullif(f.miles, 0)), 0)::bigint as fuel_share_cents,
       rs.revenue_status
  from valid_loads l
  cross join lateral app.pay_parts(l.truck_id, l.person_id, l.pu_date, l.revenue_cents, l.loaded_miles) lp
  left join bank b on b.load_id = l.id
  left join fuel f on f.truck_id = l.truck_id and f.month = app.month_of(l.pu_date)
  left join load_revenue_status rs on rs.load_id = l.id;
