-- Reporting views. All use security_invoker so row-level security still applies.

-- Effective pay percent for a person on a date: dated override, else their tier.
create or replace function app.pay_percent(p_person bigint, p_date date, p_tier bigint) returns numeric
language sql stable as $$
  select coalesce(
    (select o.percent from person_pay_overrides o
      where o.person_id = p_person and p_date between o.start_date and coalesce(o.end_date, 'infinity')
      order by o.start_date desc limit 1),
    (select t.percent from pay_tiers t where t.id = p_tier))
$$;

-- Who was on truck X on date D
create or replace function app.assignment_on(p_truck bigint, p_date date)
returns table (person_id bigint, full_name text, seat text, pay_tier_id bigint, percent numeric, team_model text)
language sql stable as $$
  select a.person_id, p.full_name, a.seat, a.pay_tier_id, app.pay_percent(a.person_id, p_date, a.pay_tier_id), t.team_model
    from truck_assignments a
    join people p on p.id = a.person_id
    join pay_tiers t on t.id = a.pay_tier_id
   where a.truck_id = p_truck and p_date between a.start_date and coalesce(a.end_date, 'infinity')
   order by a.seat
$$;

create or replace function app.month_of(d date) returns date
language sql immutable as $$ select date_trunc('month', d)::date $$;

-- Loads that count toward revenue (§8.3)
create or replace view valid_loads with (security_invoker = true) as
select l.*
  from loads l
  join entities e on e.id = l.entity_id
  left join import_batches b on b.id = l.batch_id
 where l.status <> 'canceled_unpaid'
   and (l.status <> 'tonu' or e.tonu_enabled)
   and b.voided_at is null
   and not exists (select 1 from loads c where c.corrects_id = l.id);

-- Pay per load by the rules (§8.1). Settlements reconcile against this (rule R1).
create or replace view load_pay with (security_invoker = true) as
select l.id as load_id, l.truck_id, l.entity_id, l.pu_date, l.revenue_cents,
       coalesce(sum(case when p.role = 'driver' then app.pay_percent(a.person_id, l.pu_date, a.pay_tier_id) end), 0) as driver_pct,
       coalesce(max(case when p.role = 'owner'  then app.pay_percent(a.person_id, l.pu_date, a.pay_tier_id) end), 0) as owner_pct,
       count(a.id) as people_on_truck
  from valid_loads l
  left join truck_assignments a on a.truck_id = l.truck_id
        and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')
  left join people p on p.id = a.person_id
 group by l.id, l.truck_id, l.entity_id, l.pu_date, l.revenue_cents;

-- Truck × month P&L (§8.6)
create or replace view truck_month_pnl with (security_invoker = true) as
with rev as (
  select l.truck_id, app.month_of(l.pu_date) as month,
         sum(l.revenue_cents) as gross_cents,
         sum(round(l.revenue_cents * lp.owner_pct / 100))::bigint as owner_pay_cents,
         sum(round(l.revenue_cents * lp.driver_pct / 100))::bigint as driver_pay_cents,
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

-- Overhead: business costs not tied to a truck (office, software, accounting, fleet-wide bills)
create or replace view month_overhead with (security_invoker = true) as
select app.month_of(t.posted_date) as month, t.entity_id, sum(-t.amount_cents) as overhead_cents
  from bank_tx t
  join categories c on c.id = t.category_id and c.kind = 'cost'
  left join import_batches b on b.id = t.batch_id
 where t.truck_id is null and not t.is_personal and b.voided_at is null
   and c.pnl_bucket not in ('owner_pay','driver_pay')
 group by 1, 2;

-- Truck P&L with overhead allocated for display only (§8.6)
create or replace view truck_month_pnl_alloc with (security_invoker = true) as
with method as (
  select coalesce((select value #>> '{}' from settings where key = 'overhead_method'), 'miles') as m
), oh as (select month, sum(overhead_cents) as total from month_overhead group by month),
p as (
  select t.*,
         sum(coalesce(t.miles, 0)) over (partition by t.month) as fleet_miles,
         count(*) over (partition by t.month) as fleet_trucks
    from truck_month_pnl t
)
select p.*,
       coalesce(round(oh.total *
         case when (select m from method) = 'equal' or p.fleet_miles = 0 then 1.0 / p.fleet_trucks
              else coalesce(p.miles, 0) / p.fleet_miles end), 0)::bigint as overhead_share_cents
  from p left join oh on oh.month = p.month;

create or replace view entity_month_pnl with (security_invoker = true) as
with t as (
  select entity_id, month,
         sum(gross_cents) gross_cents, sum(owner_pay_cents) owner_pay_cents, sum(driver_pay_cents) driver_pay_cents,
         sum(fuel_cents) fuel_cents, sum(truck_payment_cents) truck_payment_cents, sum(insurance_cents) insurance_cents,
         sum(repairs_cents) repairs_cents, sum(trailer_cents) trailer_cents, sum(other_cents) other_cents,
         sum(recovered_cents) recovered_cents, sum(truck_net_cents) truck_net_cents,
         sum(miles) miles, sum(load_count) load_count
    from truck_month_pnl group by 1, 2
), keys as (select entity_id, month from t union select entity_id, month from month_overhead where entity_id is not null)
select k.entity_id, k.month,
       coalesce(t.gross_cents,0) gross_cents, coalesce(t.owner_pay_cents,0) owner_pay_cents,
       coalesce(t.driver_pay_cents,0) driver_pay_cents, coalesce(t.fuel_cents,0) fuel_cents,
       coalesce(t.truck_payment_cents,0) truck_payment_cents, coalesce(t.insurance_cents,0) insurance_cents,
       coalesce(t.repairs_cents,0) repairs_cents, coalesce(t.trailer_cents,0) trailer_cents,
       coalesce(t.other_cents,0) other_cents, coalesce(t.recovered_cents,0) recovered_cents,
       coalesce(o.overhead_cents,0) overhead_cents,
       coalesce(t.truck_net_cents,0) - coalesce(o.overhead_cents,0) as net_cents,
       t.miles, coalesce(t.load_count,0) load_count
  from keys k
  left join t on t.entity_id = k.entity_id and t.month = k.month
  left join month_overhead o on o.entity_id = k.entity_id and o.month = k.month;

-- Monthly equivalent of a recurring cost
create or replace function app.monthly_equiv(p_amount bigint, p_freq text, p_start date, p_month date) returns bigint
language sql stable as $$
  select case p_freq
    when 'monthly' then p_amount
    when 'annual' then round(p_amount / 12.0)::bigint
    when 'one_time' then case when app.month_of(p_start) = p_month then p_amount else 0 end
    when 'per_period' then round(p_amount *
        (extract(day from (p_month + interval '1 month' - interval '1 day'))::numeric
         / coalesce((select (value #>> '{}')::int from settings where key = 'pay_period_days'), 7)))::bigint
  end
$$;

-- Owner-operator recovery (§2 goal 3): paid on the owner's behalf vs. deducted
create or replace view owner_recovery with (security_invoker = true) as
with months as (select distinct month from truck_month_pnl),
expected as (
  select rc.truck_id, m.month, sum(app.monthly_equiv(rc.amount_cents, rc.frequency, rc.start_date, m.month)) as expected_cents
    from recurring_costs rc
    join months m on rc.start_date <= (m.month + interval '1 month' - interval '1 day')::date
                 and coalesce(rc.end_date, 'infinity') >= m.month
   where rc.charge_to = 'owner'
   group by 1, 2
)
select p.truck_id, p.unit_no, p.entity_id, p.month,
       p.fuel_cents + p.truck_payment_cents + p.insurance_cents + p.trailer_cents + p.other_cents as paid_chargeable_cents,
       coalesce(e.expected_cents, 0) as expected_recurring_cents,
       p.recovered_cents,
       greatest(p.fuel_cents + p.truck_payment_cents + p.insurance_cents + p.trailer_cents + p.other_cents,
                p.fuel_cents + coalesce(e.expected_cents, 0)) - p.recovered_cents as short_cents,
       case when greatest(p.fuel_cents + p.truck_payment_cents + p.insurance_cents + p.trailer_cents + p.other_cents,
                          p.fuel_cents + coalesce(e.expected_cents, 0)) > 0
            then round(100.0 * p.recovered_cents / greatest(p.fuel_cents + p.truck_payment_cents + p.insurance_cents
                       + p.trailer_cents + p.other_cents, p.fuel_cents + coalesce(e.expected_cents, 0)), 1) end as recovery_pct
  from truck_month_pnl p
  left join expected e on e.truck_id = p.truck_id and e.month = p.month
 where p.ownership = 'owner_op';

create or replace view person_month_cost with (security_invoker = true) as
with m as (
  select s.person_id, app.month_of(s.period_end) as month,
         sum(s.gross_cents) gross_cents, sum(s.pay_cents) pay_cents,
         sum(s.deductions_cents) deductions_cents, sum(s.additions_cents) additions_cents, sum(s.net_cents) net_cents
    from settlements s where s.status <> 'void'
   group by 1, 2
)
select m.*,
       (select coalesce(sum(amount_cents), 0) from person_ledger pl where pl.person_id = m.person_id
         and pl.ts <= (m.month + interval '1 month' - interval '1 day')::date) as ledger_balance_cents
  from m;

create or replace view person_ledger_running with (security_invoker = true) as
select pl.*, sum(amount_cents) over (partition by person_id order by ts, id) as balance_cents
  from person_ledger pl;

create or replace view cash_vs_booked with (security_invoker = true) as
with booked as (
  select entity_id, app.month_of(pu_date) as month, sum(revenue_cents) booked_cents from valid_loads group by 1, 2
), cash as (
  select t.entity_id, app.month_of(t.posted_date) as month, sum(t.amount_cents) cash_cents
    from bank_tx t join categories c on c.id = t.category_id and c.kind = 'revenue'
   where t.entity_id is not null group by 1, 2
), keys as (select entity_id, month from booked union select entity_id, month from cash)
select k.entity_id, k.month, coalesce(b.booked_cents, 0) booked_cents, coalesce(c.cash_cents, 0) cash_cents,
       coalesce(b.booked_cents, 0) - coalesce(c.cash_cents, 0) as uncollected_cents
  from keys k left join booked b using (entity_id, month) left join cash c using (entity_id, month);

-- Queues: nothing unresolved is dropped silently (§8.5)
create or replace view q_unassigned_fuel with (security_invoker = true) as
select f.* from fuel_tx f left join import_batches b on b.id = f.batch_id
 where f.truck_id is null and b.voided_at is null;

create or replace view q_uncategorized_bank with (security_invoker = true) as
select t.*, a.nickname as account_name from bank_tx t join bank_accounts a on a.id = t.account_id
  left join import_batches b on b.id = t.batch_id
 where t.category_id is null and b.voided_at is null;

create or replace view q_unmatched_loads with (security_invoker = true) as
select l.* from loads l left join import_batches b on b.id = l.batch_id
 where (l.truck_id is null or l.person_id is null) and l.status <> 'canceled_unpaid' and b.voided_at is null;

-- Sidebar: data freshness per source
create or replace view data_freshness with (security_invoker = true) as
select 'Relay loads' as source, max(pu_date) as latest_date, (select max(imported_at) from import_batches where source like 'relay%') as last_import from loads where source = 'relay'
union all select 'Fuel cards', max((ts at time zone 'America/Chicago')::date), (select max(imported_at) from import_batches where source in ('tcs','mudflap')) from fuel_tx
union all select 'Bank & cards', max(posted_date), (select max(imported_at) from import_batches where source like 'bank%' or source = 'amex') from bank_tx
union all select 'ELD miles', max(period_end), (select max(imported_at) from import_batches where source = 'eld') from eld_miles
union all select 'GPS', max(ts::date), max(ts) from gps_positions;

-- Latest GPS fix per truck (map)
create or replace view truck_last_position with (security_invoker = true) as
select distinct on (g.truck_id) g.truck_id, t.unit_no, t.entity_id, g.ts, g.lat, g.lon, g.speed_mph, g.heading, g.source
  from gps_positions g join trucks t on t.id = g.truck_id
 order by g.truck_id, g.ts desc;

grant select on all tables in schema public to abn_app;
grant execute on all functions in schema app to abn_app;
