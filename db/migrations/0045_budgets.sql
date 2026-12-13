-- Monthly budget per company and cost type, compared with what the month P&L says.
--   budgets: an amount holds from `from_month` until a newer one for the same company and type; 0 = nothing planned, delete the row = no budget
--   budget_vs_actual: one row per month, company and type that has a budget. used_pct; for the running month expected_cents = spending so far
--   carried to the end of the month (only for costs that come day by day: fuel, driver pay, owner pay; a rent or insurance bill isn't multiplied)
create table budgets (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  entity_id    bigint not null references entities,
  bucket       text not null check (bucket in ('revenue','driver_pay','owner_pay','fuel','truck_payment','insurance','repairs','trailer','other','overhead')),
  from_month   date not null check (from_month = date_trunc('month', from_month)::date),
  amount_cents bigint not null check (amount_cents >= 0),
  note         text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, entity_id, bucket, from_month)
);
select app.secure('budgets', '{finance.view}', '{finance.edit}');
grant select, insert, update, delete on budgets to abn_app;
grant select on budgets to abn_ai;
create trigger budgets_touch before insert or update on budgets for each row execute function app.touch();
create trigger budgets_audit after insert or update or delete on budgets for each row execute function app.audit();
create trigger budgets_same_org before insert or update on budgets for each row execute function app.check_org_refs('entity_id:entities');

create view budget_vs_actual with (security_invoker = true) as
with months as (
  select distinct b.entity_id, b.bucket, m::date as month
    from budgets b cross join lateral generate_series(b.from_month, date_trunc('month', current_date), interval '1 month') m
), planned as (
  select m.*, (select b.amount_cents from budgets b where b.entity_id = m.entity_id and b.bucket = m.bucket and b.from_month <= m.month order by b.from_month desc limit 1) budget_cents from months m
), actual as (
  select p.entity_id, p.month, x.bucket, x.cents from entity_month_pnl p
   cross join lateral (values ('revenue', p.gross_cents), ('driver_pay', p.driver_pay_cents), ('owner_pay', p.owner_pay_cents), ('fuel', p.fuel_cents), ('truck_payment', p.truck_payment_cents),
     ('insurance', p.insurance_cents), ('repairs', p.repairs_cents), ('trailer', p.trailer_cents), ('other', p.other_cents), ('overhead', p.overhead_cents)) x(bucket, cents)
)
select n.month, n.entity_id, e.short_name company, n.bucket, n.budget_cents, coalesce(a.cents, 0)::bigint actual_cents, (n.budget_cents - coalesce(a.cents, 0))::bigint left_cents,
       round(100.0 * coalesce(a.cents, 0) / nullif(n.budget_cents, 0), 1) used_pct,
       case when n.month < date_trunc('month', current_date) then coalesce(a.cents, 0)
            when n.bucket in ('fuel','driver_pay','owner_pay','revenue') and extract(day from current_date) >= 5
              then round(coalesce(a.cents, 0) * extract(day from n.month + interval '1 month - 1 day') / extract(day from current_date))
            else coalesce(a.cents, 0) end::bigint expected_cents
  from planned n join entities e on e.id = n.entity_id left join actual a on a.entity_id = n.entity_id and a.month = n.month and a.bucket = n.bucket;
grant select on budget_vs_actual to abn_app, abn_ai;
