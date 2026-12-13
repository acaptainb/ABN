-- Factoring: selling invoices to a factoring company for cash now.
--   advance  paid out when the factor funds the batch       (percent of the invoice, set per factoring company)
--   fee      what the factor keeps                          (percent of the invoice, plus fees per batch such as a wire)
--   reserve  the rest, paid out after the broker pays the factor
-- Nothing changes until a factoring company is added. Invoices, payments and revenue work as before: the invoice is paid when the
-- broker pays the factor, and app.factor_settle records that payment. Fees become company overhead in the month they are charged.
--
--   app.factor_submit(company, invoice_ids, date) → batch id        app.factor_cancel(batch)                before it is funded
--   app.factor_fund(batch, date, batch_fees_cents, bank_tx_id)      the money arrived
--   app.factor_settle(item, date, collected_cents, reserve_cents)   the broker paid the factor
--   app.factor_charge_back(item, date, extra_fee_cents, note)       the broker didn't pay: the factor took its advance back
--   views: factoring_items (one row per sold invoice), factoring_balances (per factoring company)
-- All of them need finance.edit. Write through the functions only.
create table factoring_companies (
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs default app.org_id(),
  name           text not null check (length(trim(name)) > 0),
  advance_pct    numeric(5,2) not null check (advance_pct > 0 and advance_pct <= 100),
  fee_pct        numeric(5,3) not null check (fee_pct >= 0 and fee_pct < 50),
  recourse_days  int check (recourse_days between 1 and 365),          -- empty = non-recourse: the factor carries the risk
  remit_to       text,                                                 -- printed on invoices sold to them: where the broker must pay
  active         boolean not null default true,
  notes          text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, name),
  check (advance_pct + fee_pct <= 100)
);
create table factoring_batches (
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs default app.org_id(),
  company_id     bigint not null references factoring_companies,
  entity_id      bigint not null references entities,
  submitted_on   date not null,
  funded_on      date check (funded_on >= submitted_on),
  other_fees_cents bigint not null default 0 check (other_fees_cents >= 0),
  bank_tx_id     bigint references bank_tx,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create table factored_invoices (
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs default app.org_id(),
  batch_id       bigint not null references factoring_batches on delete cascade,
  invoice_id     bigint not null references invoices,
  amount_cents   bigint not null check (amount_cents > 0),             -- what was open on the invoice when it was sold
  advance_cents  bigint not null check (advance_cents >= 0),
  fee_cents      bigint not null check (fee_cents >= 0),
  status         text not null default 'open' check (status in ('open','settled','charged_back')),
  closed_on      date,
  collected_cents bigint,                                              -- what the broker paid the factor
  reserve_paid_cents bigint,                                           -- what the factor then paid out
  closing_fee_cents bigint not null default 0,                         -- more (or less) than the fee charged at funding
  payment_id     bigint references customer_payments on delete set null,
  note           text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (advance_cents + fee_cents <= amount_cents),
  check ((status = 'open') = (closed_on is null))
);
create unique index factored_invoices_once on factored_invoices (invoice_id) where status = 'open';
create index factored_invoices_batch on factored_invoices (batch_id);
create index factoring_batches_company on factoring_batches (company_id);

select app.secure('factoring_companies', '{finance.view}', '{finance.edit}');
select app.secure('factoring_batches', '{finance.view}', '{finance.edit}');
select app.secure('factored_invoices', '{finance.view}', '{finance.edit}');
grant select, insert, update on factoring_companies to abn_app;
grant select on factoring_batches, factored_invoices to abn_app;
grant select on factoring_companies, factoring_batches, factored_invoices to abn_ai;
do $$ declare t text; begin
  foreach t in array '{factoring_companies,factoring_batches,factored_invoices}'::text[] loop
    execute format('create trigger %I before insert or update on %I for each row execute function app.touch()', t || '_touch', t);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function app.audit()', t || '_audit', t);
  end loop;
end $$;
create trigger factoring_batches_same_org before insert or update on factoring_batches for each row execute function app.check_org_refs('company_id:factoring_companies', 'entity_id:entities', 'bank_tx_id:bank_tx');
create trigger factored_invoices_same_org before insert or update on factored_invoices for each row execute function app.check_org_refs('batch_id:factoring_batches', 'invoice_id:invoices', 'payment_id:customer_payments');

-- ───────────── steps ─────────────
create or replace function app.factor_allowed(p_day date) returns bigint
language plpgsql stable security definer set search_path = public as $$
begin
  if app.org_id() is null or not app.can('finance.edit') then raise exception 'Your role can''t change factoring'; end if;
  if p_day is null then raise exception 'A date is needed'; end if;
  if p_day > current_date + 1 then raise exception 'That date is in the future'; end if;
  if exists (select 1 from month_locks where org_id = app.org_id() and month = app.month_of(p_day)) then raise exception '% is closed', to_char(p_day, 'FMMonth YYYY'); end if;
  return app.org_id();
end $$;

create or replace function app.factor_submit(p_company bigint, p_invoices bigint[], p_day date) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_org bigint := app.factor_allowed(p_day); c factoring_companies; v_batch bigint; v_ids bigint[]; v_entities bigint[]; r record;
begin
  select * into c from factoring_companies where id = p_company and org_id = v_org and active;
  if c.id is null then raise exception 'Choose an active factoring company'; end if;
  select array_agg(distinct x) into v_ids from unnest(p_invoices) x where x is not null;
  if v_ids is null then raise exception 'Choose at least one invoice'; end if;
  perform 1 from invoices where id = any(v_ids) and org_id = v_org order by id for update;       -- two people at once: the second waits, then sees it is sold
  select array_agg(distinct entity_id) into v_entities from invoices where id = any(v_ids) and org_id = v_org;
  if cardinality(v_entities) is distinct from 1 then raise exception 'All invoices in a batch must be from the same company'; end if;
  insert into factoring_batches (org_id, company_id, entity_id, submitted_on) values (v_org, c.id, v_entities[1], p_day) returning id into v_batch;
  for r in select x id, b.invoice_number, b.status, b.balance_cents, exists (select 1 from factored_invoices f where f.invoice_id = x and f.status = 'open') sold
             from unnest(v_ids) x left join invoice_balances b on b.invoice_id = x and b.org_id = v_org loop
    if r.invoice_number is null then raise exception 'Invoice not found'; end if;
    if r.status <> 'sent' then raise exception 'Invoice % is %, only sent invoices can be factored', r.invoice_number, r.status; end if;
    if r.sold then raise exception 'Invoice % is already with a factoring company', r.invoice_number; end if;
    if r.balance_cents <= 0 then raise exception 'Invoice % has nothing left to pay', r.invoice_number; end if;
    insert into factored_invoices (org_id, batch_id, invoice_id, amount_cents, advance_cents, fee_cents)
    select v_org, v_batch, r.id, r.balance_cents, least(round(r.balance_cents * c.advance_pct / 100), r.balance_cents - fee), fee
      from (select round(r.balance_cents * c.fee_pct / 100)::bigint fee) x;
  end loop;
  return v_batch;
end $$;

create or replace function app.factor_cancel(p_batch bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_org bigint := app.factor_allowed(current_date);
begin
  delete from factoring_batches where id = p_batch and org_id = v_org and funded_on is null;
  if not found then raise exception 'Only a batch that isn''t funded yet can be cancelled'; end if;
end $$;

create or replace function app.factor_fund(p_batch bigint, p_day date, p_other_fees bigint default 0, p_bank_tx bigint default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_org bigint := app.factor_allowed(p_day); b factoring_batches; v_net bigint; v_bank bigint;
begin
  select * into b from factoring_batches where id = p_batch and org_id = v_org for update;
  if b.id is null then raise exception 'Batch not found'; end if;
  if b.funded_on is not null then raise exception 'This batch is already funded'; end if;
  if p_day < b.submitted_on then raise exception 'It can''t be funded before it was submitted (%)', b.submitted_on; end if;
  if coalesce(p_other_fees, 0) < 0 then raise exception 'Fees can''t be negative'; end if;
  select sum(advance_cents) - coalesce(p_other_fees, 0) into v_net from factored_invoices where batch_id = b.id;
  if v_net < 0 then raise exception 'The batch fees are higher than the advance'; end if;
  if p_bank_tx is not null then
    select amount_cents into v_bank from bank_tx where id = p_bank_tx and org_id = v_org;
    if v_bank is distinct from v_net then raise exception 'That deposit is %, but the advance after fees is %', to_char(coalesce(v_bank, 0) / 100.0, 'FM$999,999,990.00'), to_char(v_net / 100.0, 'FM$999,999,990.00'); end if;
  end if;
  update factoring_batches set funded_on = p_day, other_fees_cents = coalesce(p_other_fees, 0), bank_tx_id = p_bank_tx where id = b.id;
  return v_net;                                                         -- what should have arrived at the bank
end $$;

create or replace function app.factor_item(p_item bigint, p_day date) returns factored_invoices
language plpgsql security definer set search_path = public as $$
declare v_org bigint := app.factor_allowed(p_day); i factored_invoices; v_funded date;
begin
  select * into i from factored_invoices where id = p_item and org_id = v_org for update;
  if i.id is null then raise exception 'Not found'; end if;
  if i.status <> 'open' then raise exception 'This invoice is already closed with the factoring company'; end if;
  select funded_on into v_funded from factoring_batches where id = i.batch_id;
  if v_funded is null then raise exception 'The batch isn''t funded yet'; end if;
  if p_day < v_funded then raise exception 'That is before the batch was funded (%)', v_funded; end if;
  return i;
end $$;

-- The broker paid the factor. Records the customer's payment, so the invoice closes as usual.
-- What isn't explained by the advance and the reserve paid out is the factor's fee: collected − advance − reserve.
create or replace function app.factor_settle(p_item bigint, p_day date, p_collected bigint default null, p_reserve bigint default null) returns void
language plpgsql security definer set search_path = public as $$
declare i factored_invoices := app.factor_item(p_item, p_day); v_got bigint := coalesce(p_collected, i.amount_cents); v_res bigint; v_fee bigint; v_open bigint; v_cust bigint; v_no text; v_pay bigint;
begin
  select customer_id, balance_cents, invoice_number into v_cust, v_open, v_no from invoice_balances where invoice_id = i.invoice_id;
  if v_got <= 0 then raise exception 'Enter what the broker paid, or use "charged back"'; end if;
  if v_got > v_open then raise exception 'Only % is still open on invoice %', to_char(v_open / 100.0, 'FM$999,999,990.00'), v_no; end if;
  v_res := coalesce(p_reserve, greatest(v_got - i.advance_cents - i.fee_cents, 0));
  v_fee := v_got - i.advance_cents - v_res;
  if v_res < 0 then raise exception 'The reserve can''t be negative'; end if;
  if v_fee < 0 and v_got >= i.advance_cents then raise exception 'The factor can''t pay out more than the broker paid: at most %', to_char((v_got - i.advance_cents) / 100.0, 'FM$999,999,990.00'); end if;
  if v_fee < 0 then raise exception 'The broker paid less than the advance: the factor takes the rest back. Use "charged back" for this invoice'; end if;
  insert into customer_payments (org_id, customer_id, received_on, amount_cents, method, reference, notes)
  values (i.org_id, v_cust, p_day, v_got, 'factoring', v_no, 'Paid to the factoring company') returning id into v_pay;
  insert into payment_allocations (org_id, payment_id, invoice_id, amount_cents) values (i.org_id, v_pay, i.invoice_id, v_got);
  update factored_invoices set status = 'settled', closed_on = p_day, collected_cents = v_got, reserve_paid_cents = v_res, closing_fee_cents = v_fee - i.fee_cents, payment_id = v_pay where id = i.id;
end $$;

-- The broker didn't pay (or paid you directly): the factor took its advance back. The invoice is yours to collect again.
create or replace function app.factor_charge_back(p_item bigint, p_day date, p_extra_fee bigint default 0, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare i factored_invoices := app.factor_item(p_item, p_day);
begin
  if i.fee_cents + coalesce(p_extra_fee, 0) < 0 then raise exception 'The factor can''t give back more than its fee'; end if;
  update factored_invoices set status = 'charged_back', closed_on = p_day, closing_fee_cents = coalesce(p_extra_fee, 0), note = left(p_note, 500) where id = i.id;
end $$;

-- A sold invoice can't be voided, and its lines can't change under the factor.
create or replace function app.guard_factored() returns trigger language plpgsql security definer set search_path = public as $$
declare v_inv bigint; me jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
begin
  v_inv := (me ->> case when tg_table_name = 'invoices' then 'id' else 'invoice_id' end)::bigint;
  if exists (select 1 from factored_invoices where invoice_id = v_inv and status = 'open')
     and (tg_table_name = 'invoice_lines' or tg_op = 'DELETE' or me ->> 'status' is distinct from to_jsonb(old) ->> 'status') then
    raise exception 'This invoice is with the factoring company. Cancel the batch or record a charge-back first';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger invoices_factored before update or delete on invoices for each row execute function app.guard_factored();
create trigger invoice_lines_factored before insert or update or delete on invoice_lines for each row execute function app.guard_factored();

-- ───────────── views ─────────────
create view factoring_items with (security_invoker = true) as
select f.id, f.batch_id, b.company_id, c.name company, b.entity_id, f.invoice_id, i.invoice_number, i.customer_id, cu.name customer, f.amount_cents, f.advance_cents, f.fee_cents,
       f.amount_cents - f.advance_cents - f.fee_cents as reserve_cents, f.closing_fee_cents, f.collected_cents, f.reserve_paid_cents,
       case when f.status <> 'open' then f.status when b.funded_on is null then 'submitted' else 'funded' end status,
       b.submitted_on, b.funded_on, f.closed_on, f.note,
       case when f.status = 'open' and b.funded_on is not null then current_date - b.funded_on end days_out,
       case when f.status = 'open' and b.funded_on is not null and c.recourse_days is not null then b.funded_on + c.recourse_days end recourse_on,
       -- someone recorded the broker's payment the normal way: the money may belong to the factor
       f.status = 'open' and exists (select 1 from payment_allocations a join customer_payments p on p.id = a.payment_id where a.invoice_id = f.invoice_id and p.created_at > f.created_at) as paid_to_us
  from factored_invoices f join factoring_batches b on b.id = f.batch_id join factoring_companies c on c.id = b.company_id
  join invoices i on i.id = f.invoice_id join customers cu on cu.id = i.customer_id;

create view factoring_balances with (security_invoker = true) as
select c.id company_id, c.name, c.advance_pct, c.fee_pct, c.recourse_days, c.active,
       count(x.id) filter (where x.status = 'funded') open_invoices,
       coalesce(sum(x.amount_cents) filter (where x.status = 'funded'), 0)::bigint open_cents,           -- sold, broker hasn't paid the factor
       coalesce(sum(x.advance_cents) filter (where x.status = 'funded'), 0)::bigint advanced_cents,
       coalesce(sum(x.reserve_cents) filter (where x.status = 'funded'), 0)::bigint reserve_cents,       -- still coming to you
       coalesce(sum(x.amount_cents) filter (where x.status = 'submitted'), 0)::bigint submitted_cents,
       (coalesce(sum(x.fee_cents) filter (where x.funded_on >= date_trunc('year', current_date)), 0) + coalesce(sum(x.closing_fee_cents) filter (where x.closed_on >= date_trunc('year', current_date)), 0)
         + (select coalesce(sum(b.other_fees_cents), 0) from factoring_batches b where b.company_id = c.id and b.funded_on >= date_trunc('year', current_date)))::bigint fees_this_year_cents
  from factoring_companies c left join factoring_items x on x.company_id = c.id
 group by c.id;
grant select on factoring_items, factoring_balances to abn_app, abn_ai;

-- The factor's fee never shows on the bank statement (the deposit is just smaller), so it is added to overhead here.
create or replace view month_overhead with (security_invoker = true) as
select month, entity_id, sum(cents)::bigint as overhead_cents from (
  select app.month_of(t.posted_date) as month, t.entity_id, -t.amount_cents as cents
    from bank_tx_lines t join categories c on c.id = t.category_id and c.kind = 'cost' left join import_batches b on b.id = t.batch_id
   where t.truck_id is null and not t.is_personal and b.voided_at is null and c.pnl_bucket not in ('owner_pay','driver_pay')
  union all
  select app.month_of(b.funded_on), b.entity_id, b.other_fees_cents from factoring_batches b where b.funded_on is not null and b.other_fees_cents > 0
  union all
  select app.month_of(b.funded_on), b.entity_id, f.fee_cents from factored_invoices f join factoring_batches b on b.id = f.batch_id where b.funded_on is not null and f.fee_cents > 0
  union all
  select app.month_of(f.closed_on), b.entity_id, f.closing_fee_cents from factored_invoices f join factoring_batches b on b.id = f.batch_id where f.closing_fee_cents <> 0
) x group by 1, 2;

-- Worker: the advance may have to be paid back soon, or the broker paid the wrong company.
create or replace function app.run_factoring() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select f.org_id, x.* from factoring_items x join factored_invoices f on f.id = x.id where x.status = 'funded' loop
    if r.recourse_on <= current_date + 10 then
      n := n + app.notify(r.org_id, '{finance.view}', 'factoring', format('%s hasn''t paid %s for invoice %s', r.customer, r.company, r.invoice_number),
        format('Funded %s days ago. From %s, %s may take back its %s advance. Call the broker.', r.days_out, to_char(r.recourse_on, 'Mon DD'), r.company, to_char(r.advance_cents / 100.0, 'FM$999,999,990.00')),
        '/finance/invoices/' || r.invoice_id, case when r.recourse_on <= current_date + 3 then 'high' else 'warn' end, 'factor:' || r.id || case when r.recourse_on <= current_date + 3 then ':now' else ':soon' end);
    end if;
    if r.paid_to_us then
      n := n + app.notify(r.org_id, '{finance.view}', 'factoring', format('Invoice %s was sold to %s, but a payment was recorded here', r.invoice_number, r.company),
        format('If %s paid you by mistake, that money belongs to %s.', r.customer, r.company), '/finance/invoices/' || r.invoice_id, 'high', 'factorpaid:' || r.id);
    end if;
  end loop;
  return n;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.factor_allowed(date), app.factor_submit(bigint, bigint[], date), app.factor_cancel(bigint), app.factor_fund(bigint, date, bigint, bigint),
  app.factor_settle(bigint, date, bigint, bigint), app.factor_charge_back(bigint, date, bigint, text), app.run_factoring() to abn_app;
