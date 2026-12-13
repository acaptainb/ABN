-- Load profit no longer charges owner-operators' fuel to the company. That fuel is deducted from their settlement, so counting it
-- here too made nearly every owner-operator load look like a loss (load page, profit by load/lane/customer, insights, truck ranking).
-- The month P&L is unchanged: it shows the fuel as paid and the deduction as recovered once the settlement is approved.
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
       case when t.ownership = 'owner_op' then 0
            else coalesce(round(f.fuel_cents * l.loaded_miles / nullif(f.miles, 0)), 0) end::bigint as fuel_share_cents,
       rs.revenue_status
  from valid_loads l
  cross join lateral app.pay_parts(l.truck_id, l.person_id, l.pu_date, l.revenue_cents, l.loaded_miles) lp
  left join trucks t on t.id = l.truck_id
  left join bank b on b.load_id = l.id
  left join fuel f on f.truck_id = l.truck_id and f.month = app.month_of(l.pu_date)
  left join load_revenue_status rs on rs.load_id = l.id;
