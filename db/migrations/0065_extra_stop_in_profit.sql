-- Load profit now counts extra-stop pay as pay, the same way the settlement engine adds it: each payee with pay terms gets their
-- tier's rate for every stop past two (all drivers added up, the owner once), and only on completed loads, never a TONU or a
-- canceled one. Worked out from the rules, not read from settlement lines, so a drafted settlement doesn't count it twice.
create or replace function app.extra_stop_pay(p_load bigint, p_truck bigint, p_person bigint, p_date date)
returns bigint language sql stable as $$
  select (coalesce(sum(t.extra_stop_cents) filter (where a.role = 'driver'), 0)
          + coalesce(max(t.extra_stop_cents) filter (where a.role = 'owner'), 0))::bigint
         * greatest(0, (select count(*) from load_stops s where s.load_id = p_load) - 2)
    from app.payees(p_truck, p_person, p_date) a
    join pay_tiers t on t.id = a.pay_tier_id
   where exists (select 1 from app.pay_terms(a.person_id, p_date, a.pay_tier_id))
$$;
revoke execute on function app.extra_stop_pay(bigint, bigint, bigint, date) from public;
grant execute on function app.extra_stop_pay(bigint, bigint, bigint, date) to abn_app, abn_ai;

create or replace view load_profit with (security_invoker = true) as
with fuel as (
  select truck_id, month, fuel_cents, miles from truck_month_fuel
), bank as (
  select load_id, sum(-amount_cents) cents from bank_tx_lines where load_id is not null and amount_cents < 0 group by 1
)
select l.id load_id, l.entity_id, l.truck_id, l.person_id, l.customer_id, l.pu_date, app.month_of(l.pu_date) as month,
       coalesce(l.load_number, l.trip_id) load_number, l.origin_city, l.origin_state, l.dest_city, l.dest_state,
       l.loaded_miles, l.revenue_cents,
       lp.driver_pay_cents + lp.owner_pay_cents
         + case when l.status = 'completed' then app.extra_stop_pay(l.id, l.truck_id, l.person_id, l.pu_date) else 0 end as pay_cents,
       (coalesce((select sum(amount_cents) from load_expenses e where e.load_id = l.id and e.paid_by = 'company'), 0)
         + coalesce(b.cents, 0))::bigint as expense_cents,
       case when t.ownership = 'owner_op' then 0
            else coalesce(round(f.fuel_cents * l.loaded_miles / nullif(f.miles, 0)), 0) end::bigint as fuel_share_cents,
       rs.revenue_status
  from valid_loads l
  cross join lateral app.pay_parts(l.truck_id, l.person_id, l.pu_date, l.revenue_cents, l.loaded_miles) lp
  left join trucks t on t.id = l.truck_id
  left join bank b on b.load_id = l.id
  left join fuel f on f.truck_id = l.truck_id and f.month = app.month_of(l.pu_date)
  left join load_revenue_status rs on rs.load_id = l.id;
