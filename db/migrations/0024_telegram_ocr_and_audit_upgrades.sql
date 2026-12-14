-- Rev 4: schema for Telegram, OCR / AI inbox upgrades, tolls, bank splits and the audit fixes.
--   1. New columns (loads, fuel_tx, recurring_costs, customers, ai_inbox, trucks, settlements' lines, ledger)
--   2. New tables (telegram_links, telegram_pairing_codes, bank_tx_splits, toll_tx, worker_heartbeats, truck_performance_cache)
--   3. Pay: fill-in drivers (loads.person_id) are paid instead of the truck's regular driver
--   4. Money views rebuilt: every *_cents column is bigint, bank splits respected, tractor gallons only for MPG/IFTA
--   5. New views: ifta_by_truck, ifta_by_entity, month_in_transit_bridge, broker_scorecard, bank_tx_lines, load_payees
--   6. Settlements: capped escrow, negative net carried to the next settlement
--   7. SELECT-only role for ABN AI queries
set client_min_messages = warning;

-- ═════════════ 1. columns ═════════════
alter table loads
  add column route_polyline   text,
  add column route_miles      numeric(9,1),
  add column reefer_temp_f    smallint,
  add column reefer_mode      text check (reefer_mode in ('continuous','cycle')),
  add column precool_required boolean not null default false,
  add column seal_number      text,
  add column pod_verified     boolean not null default false,
  add column pod_hold_pay     boolean not null default false,   -- true: not paid to the driver until pod_verified
  add column rate_con_cents   bigint check (rate_con_cents >= 0),
  add column short_pay_reason text;

alter table fuel_tx
  add column tractor_gal numeric(9,3),
  add column reefer_gal  numeric(9,3),
  add column def_gal     numeric(9,3);
update fuel_tx set tractor_gal = case when product = 'diesel' then gallons end,
                   reefer_gal  = case when product = 'reefer' then gallons end,
                   def_gal     = case when product = 'def'    then gallons end
 where product in ('diesel','reefer','def');
-- A diesel purchase can be divided between tractor and reefer tanks, but never adds up to more or less than was bought.
alter table fuel_tx add constraint fuel_tx_split_total check (
  num_nonnulls(tractor_gal, reefer_gal, def_gal) = 0 or gallons is null
  or abs(coalesce(tractor_gal, 0) + coalesce(reefer_gal, 0) + coalesce(def_gal, 0) - gallons) <= 0.01);

create or replace function app.fuel_split() returns trigger language plpgsql as $$
begin
  if num_nonnulls(new.tractor_gal, new.reefer_gal, new.def_gal) = 0 then
    if new.product = 'diesel' then new.tractor_gal := new.gallons;
    elsif new.product = 'reefer' then new.reefer_gal := new.gallons;
    elsif new.product = 'def' then new.def_gal := new.gallons;
    end if;
  end if;
  return new;
end $$;
create trigger fuel_tx_split before insert on fuel_tx for each row execute function app.fuel_split();

alter table recurring_costs add column target_cap_cents bigint check (target_cap_cents > 0);   -- escrow: stop deducting once this much is held
alter table customers
  add column fmcsa_status     text,
  add column fmcsa_checked_at timestamptz,
  add column verified_domains text[] not null default '{}';
alter table ai_inbox
  add column proposal_type text,        -- 'load_revision' | null (a normal new item)
  add column diff_json     jsonb,       -- load_revision: [{"field","old","new"}]
  add column fmcsa_check   jsonb,
  add column ocr_engine    text,
  add column blur_score    numeric;
alter table trucks add column toll_transponder text;
create unique index trucks_toll_transponder on trucks (org_id, toll_transponder) where toll_transponder is not null;

-- 'carryover' = a negative settlement moved to the next one · 'escrow' = capped deposit held for the person
alter table settlement_lines add column origin text check (origin in ('carryover'));
alter table person_ledger    add column origin text check (origin in ('carryover','escrow'));
create index person_ledger_origin on person_ledger (person_id, origin) where origin is not null;

-- ═════════════ 2. tables ═════════════
create table telegram_links (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  user_id      bigint references users,
  person_id    bigint references people,
  chat_id      bigint not null,            -- private chat only; groups are never linked
  username     text,
  first_name   text,
  language     text not null default 'tg' check (language in ('tg','en')),
  active       boolean not null default true,
  linked_at    timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at   timestamptz,
  check (user_id is not null or person_id is not null)
);
create unique index telegram_links_chat on telegram_links (chat_id) where active;
create index telegram_links_person on telegram_links (org_id, person_id) where active;

create table telegram_pairing_codes (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  user_id    bigint references users,
  person_id  bigint references people,
  code       text not null check (code ~ '^[0-9]{6}$'),
  expires_at timestamptz not null default now() + interval '15 minutes',
  used_at    timestamptz,
  created_by bigint references users default app.uid(),
  created_at timestamptz not null default now(),
  check (user_id is not null or person_id is not null)
);
create unique index telegram_pairing_codes_open on telegram_pairing_codes (code) where used_at is null;

-- One bank payment that covers several things (two trucks' insurance, part fuel part repair…)
create table bank_tx_splits (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  bank_tx_id   bigint not null references bank_tx on delete cascade,
  amount_cents bigint not null check (amount_cents <> 0),   -- same sign as the bank row (negative = money out)
  category_id  bigint references categories,
  entity_id    bigint references entities,
  truck_id     bigint references trucks,
  person_id    bigint references people,
  load_id      bigint references loads,
  note         text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create index bank_tx_splits_tx on bank_tx_splits (bank_tx_id);

-- Checked at commit, so a screen can replace all parts of a payment in one transaction
create or replace function app.check_bank_split() returns trigger
language plpgsql security definer set search_path = public as $$
declare tx bigint := case when tg_op = 'DELETE' then old.bank_tx_id else new.bank_tx_id end; total bigint; whole bigint;
begin
  select sum(amount_cents)::bigint into total from bank_tx_splits where bank_tx_id = tx;
  select amount_cents into whole from bank_tx where id = tx;
  if total is not null and whole is not null and total <> whole then
    raise exception 'The parts add up to %, but the payment is %', to_char(total / 100.0, 'FM999,999,990.00'), to_char(whole / 100.0, 'FM999,999,990.00');
  end if;
  return null;
end $$;
create constraint trigger bank_tx_splits_total after insert or update or delete on bank_tx_splits
  deferrable initially deferred for each row execute function app.check_bank_split();

create table toll_tx (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  batch_id     bigint references import_batches,
  provider     text not null,                  -- PrePass, Bestpass, E-ZPass…
  transponder  text not null default '',
  plate        text,
  ts           timestamptz not null,
  has_time     boolean not null default true,  -- false: the statement only had a date
  posted_date  date,
  agency       text,
  plaza        text not null default '',
  state        text,
  amount_cents bigint not null,                -- positive = cost, negative = credit
  truck_id     bigint references trucks,
  seq          int not null default 1,
  raw          jsonb,
  created_at timestamptz not null default now(), created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, provider, transponder, ts, plaza, amount_cents, seq)
);
create index toll_tx_truck_ts on toll_tx (truck_id, ts);

create table worker_heartbeats (
  org_id  bigint not null references orgs default app.org_id(),
  worker  text not null,                       -- 'worker', 'ai-queue', later 'telegram'
  beat_at timestamptz not null default now(),
  status  text not null default 'ok' check (status in ('ok','error')),
  detail  jsonb not null default '{}',
  primary key (org_id, worker)
);

create table truck_performance_cache (
  org_id      bigint not null references orgs default app.org_id(),
  days        int not null,
  truck_id    bigint not null references trucks on delete cascade,
  row_data    jsonb not null,
  computed_at timestamptz not null default now(),
  primary key (org_id, days, truck_id)
);

select app.secure('telegram_links',          '{drivers.view,employees.view}', '{drivers.edit,employees.edit}');
select app.secure('telegram_pairing_codes',  '{drivers.edit,employees.edit}', '{drivers.edit,employees.edit}');
select app.secure('bank_tx_splits',          '{finance.view}', '{finance.edit}');
select app.secure('toll_tx',                 '{fleet.view,finance.view}', '{imports.create,fleet.edit}');
select app.secure('worker_heartbeats',       '{settings.view,settings.manage}', '{settings.manage}');
select app.secure('truck_performance_cache', '{finance.view}', '{finance.edit}');
-- everyone may see their own Telegram link
create policy telegram_links_self on telegram_links for select
  using (org_id = (select app.org_id()) and (user_id = (select app.uid()) or person_id = (select app.person_id())));

grant select, update on telegram_links to abn_app;                  -- linking happens only through app.redeem_telegram_code
grant select (id, org_id, user_id, person_id, expires_at, used_at, created_by, created_at) on telegram_pairing_codes to abn_app;   -- never the code
grant select, insert, update, delete on bank_tx_splits, toll_tx, truck_performance_cache to abn_app;
grant select on worker_heartbeats to abn_app;

create trigger bank_tx_splits_touch before insert or update on bank_tx_splits for each row execute function app.touch();
create trigger bank_tx_splits_audit after insert or update or delete on bank_tx_splits for each row execute function app.audit();
create trigger bank_tx_splits_live after insert or update or delete on bank_tx_splits for each row execute function app.live_notify('finance');
create trigger bank_tx_splits_same_org before insert or update on bank_tx_splits for each row
  execute function app.check_org_refs('bank_tx_id:bank_tx','category_id:categories','entity_id:entities','truck_id:trucks','person_id:people','load_id:loads');
create trigger toll_tx_touch before update on toll_tx for each row execute function app.touch_updated();
create trigger toll_tx_same_org before insert or update on toll_tx for each row
  execute function app.check_org_refs('batch_id:import_batches','truck_id:trucks');
create trigger telegram_links_audit after insert or update or delete on telegram_links for each row execute function app.audit();
create trigger telegram_links_same_org before insert or update on telegram_links for each row
  execute function app.check_org_refs('user_id:users','person_id:people');
create trigger telegram_codes_same_org before insert or update on telegram_pairing_codes for each row
  execute function app.check_org_refs('user_id:users','person_id:people');

-- Pairing code for yourself, or (office) for a driver. Shown once; a new code cancels the old one.
create or replace function app.create_telegram_code(p_person bigint default null) returns table (code text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_user bigint; v_person bigint; v_code text;
begin
  if app.org_id() is null then raise exception 'Sign in first'; end if;
  if p_person is null or p_person = app.person_id() then
    v_user := app.uid(); v_person := app.person_id();
  else
    if not app.can('drivers.edit', 'employees.edit') then raise exception 'Your role can''t link other people'; end if;
    select id into v_person from people where id = p_person and org_id = app.org_id();
    if v_person is null then raise exception 'Person not found'; end if;
    select id into v_user from users where person_id = v_person and org_id = app.org_id() and active order by id limit 1;
  end if;
  delete from telegram_pairing_codes c where c.used_at is null
     and (c.expires_at < now() or c.person_id = v_person or (v_person is null and c.user_id = v_user));
  for i in 1 .. 20 loop
    v_code := lpad((('x' || substr(md5(gen_random_uuid()::text), 1, 7))::bit(28)::int % 1000000)::text, 6, '0');
    begin
      return query insert into telegram_pairing_codes as t (org_id, user_id, person_id, code) values (app.org_id(), v_user, v_person, v_code)
        returning t.code, t.expires_at;
      return;
    exception when unique_violation then null;   -- another open code has the same digits: try again
    end;
  end loop;
  raise exception 'Could not make a code, try again';
end $$;

-- Called by the bot only (worker connection). Five wrong codes in 15 minutes blocks that chat.
create or replace function app.redeem_telegram_code(p_code text, p_chat bigint, p_username text, p_first_name text)
returns table (ok boolean, message text, org_id bigint, user_id bigint, person_id bigint)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare c telegram_pairing_codes; who text := 'telegram:' || p_chat;
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  if p_chat <= 0 then return query select false, 'private_chat_only', null::bigint, null::bigint, null::bigint; return; end if;
  if app.login_blocked(who, null) then return query select false, 'blocked', null::bigint, null::bigint, null::bigint; return; end if;
  update telegram_pairing_codes t set used_at = now()
   where t.code = p_code and t.used_at is null and t.expires_at > now() returning * into c;
  perform app.record_login(who, null, c.id is not null);
  if c.id is null then return query select false, 'bad_code', null::bigint, null::bigint, null::bigint; return; end if;
  update telegram_links l set active = false, revoked_at = now()
   where l.active and (l.chat_id = p_chat or (l.org_id = c.org_id and (l.person_id = c.person_id or l.user_id = c.user_id)));
  insert into telegram_links (org_id, user_id, person_id, chat_id, username, first_name)
  values (c.org_id, c.user_id, c.person_id, p_chat, left(p_username, 64), left(p_first_name, 64));
  return query select true, 'linked', c.org_id, c.user_id, c.person_id;
end $$;

-- One row per company so every company can see that the background worker is alive
create or replace function app.heartbeat(p_worker text, p_status text, p_detail jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  insert into worker_heartbeats (org_id, worker, beat_at, status, detail)
  select id, p_worker, now(), p_status, coalesce(p_detail, '{}') from orgs where active
  on conflict (org_id, worker) do update set beat_at = excluded.beat_at, status = excluded.status, detail = excluded.detail;
end $$;

-- ═════════════ defaults for every company ═════════════
alter function app.seed_org(bigint) rename to seed_org_base;
create function app.seed_org(p_org bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform app.seed_org_base(p_org);
  insert into categories (org_id, name, kind, pnl_bucket, deductible_pct) values
    (p_org, 'Intercompany Transfer', 'transfer', null, 0)     -- between our own LLCs: never profit or loss
  on conflict do nothing;
  insert into alert_rule_settings (org_id, rule_code, name, description, severity, params) values
    (p_org, 'T1', 'Toll without a reason', 'Toll on a truck with no load, on an unknown transponder, or charged twice', 'med',
       '{"load_margin_days": 1, "duplicate_minutes": 10, "min_amount_cents": 500}'),
    (p_org, 'P1', 'Paid settlement not in the bank', 'Settlement marked paid with no matching payment leaving a bank account', 'high', '{"window_days": 7}')
  on conflict do nothing;
  update alert_rule_settings set params = (params - 'max_time_gap_min') || '{"window_before_min": 120, "window_after_min": 30}'
   where org_id = p_org and rule_code = 'F5' and not params ? 'window_before_min';
end $$;
select app.seed_org(id) from orgs;

-- ═════════════ 3. who is paid for a load ═════════════
-- valid_loads refreshed so the new load columns are visible
create or replace view valid_loads with (security_invoker = true) as
select l.*
  from loads l
  join entities e on e.id = l.entity_id
  left join import_batches b on b.id = l.batch_id
 where l.status <> 'canceled_unpaid'
   and (l.status <> 'tonu' or e.tonu_enabled)
   and b.voided_at is null
   and not exists (select 1 from loads c where c.corrects_id = l.id);

-- Everyone assigned to the truck on the pickup date. When the load names a company driver who was NOT
-- assigned to that truck (a fill-in), they replace the truck's regular drivers; an owner-operator stays.
-- A fill-in's pay terms are their own: the tier of their assignment that day, else their latest one before it.
create view load_payees with (security_invoker = true) as
with fill as (
  select l.id load_id, l.person_id,
         (select a.pay_tier_id from truck_assignments a where a.person_id = l.person_id and a.start_date <= l.pu_date
           order by (l.pu_date <= coalesce(a.end_date, 'infinity')) desc, a.start_date desc limit 1) pay_tier_id
    from loads l join people p on p.id = l.person_id and p.role = 'driver'
   where l.pu_date is not null
     and not exists (select 1 from truck_assignments a where a.truck_id = l.truck_id and a.person_id = l.person_id
                        and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity'))
)
select l.id load_id, a.person_id, p.role, a.seat, a.pay_tier_id, false is_fill_in
  from loads l
  join truck_assignments a on a.truck_id = l.truck_id and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')
  join people p on p.id = a.person_id
 where p.role <> 'driver' or not exists (select 1 from fill f where f.load_id = l.id)
union all
select f.load_id, f.person_id, 'driver', 'solo', f.pay_tier_id, true from fill f;

-- ═════════════ 4. money views (bigint cents) ═════════════
drop view truck_month_pnl_alloc, entity_month_pnl, owner_recovery, load_profit, truck_month_pnl, month_overhead,
          cash_vs_booked, load_revenue_status, invoice_balances, person_month_cost, person_ledger_running, load_pay, q_uncategorized_bank;

-- Bank money as it should be counted: the parts of a split payment, otherwise the payment itself
create view bank_tx_lines with (security_invoker = true) as
select t.id bank_tx_id, null::bigint split_id, t.org_id, t.batch_id, t.account_id, t.posted_date, t.description, t.payee,
       t.amount_cents, t.category_id, t.entity_id, t.truck_id, t.person_id, t.load_id, t.is_personal, t.note
  from bank_tx t where not exists (select 1 from bank_tx_splits s where s.bank_tx_id = t.id)
union all
select t.id, s.id, t.org_id, t.batch_id, t.account_id, t.posted_date, t.description, t.payee,
       s.amount_cents, s.category_id, coalesce(s.entity_id, t.entity_id), s.truck_id, s.person_id, s.load_id, t.is_personal, coalesce(s.note, t.note)
  from bank_tx_splits s join bank_tx t on t.id = s.bank_tx_id;

create view load_pay with (security_invoker = true) as
select l.id as load_id, l.truck_id, l.entity_id, l.pu_date, l.revenue_cents,
       coalesce(sum(app.pay_percent(a.person_id, l.pu_date, a.pay_tier_id)) filter (where a.role = 'driver'), 0) as driver_pct,
       coalesce(max(app.pay_percent(a.person_id, l.pu_date, a.pay_tier_id)) filter (where a.role = 'owner'), 0) as owner_pct,
       count(a.person_id) filter (where exists (select 1 from app.pay_terms(a.person_id, l.pu_date, a.pay_tier_id))) as people_on_truck,
       coalesce(sum(app.pay_for_load(a.person_id, l.pu_date, a.pay_tier_id, l.revenue_cents, l.loaded_miles)) filter (where a.role = 'driver'), 0)::bigint as driver_pay_cents,
       coalesce(max(app.pay_for_load(a.person_id, l.pu_date, a.pay_tier_id, l.revenue_cents, l.loaded_miles)) filter (where a.role = 'owner'), 0)::bigint as owner_pay_cents,
       coalesce(bool_or(a.is_fill_in), false) as has_fill_in
  from valid_loads l left join load_payees a on a.load_id = l.id
 group by l.id, l.truck_id, l.entity_id, l.pu_date, l.revenue_cents, l.loaded_miles;

create view truck_month_pnl with (security_invoker = true) as
with rev as (
  select l.truck_id, app.month_of(l.pu_date) as month,
         sum(l.revenue_cents) as gross_cents,
         sum(lp.owner_pay_cents) as owner_pay_cents,
         sum(lp.driver_pay_cents) as driver_pay_cents,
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
), keys as (
  select truck_id, month from rev union select truck_id, month from fuel
  union select truck_id, month from bank union select truck_id, month from recovered
  union select truck_id, month from eld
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

create view month_overhead with (security_invoker = true) as
select app.month_of(t.posted_date) as month, t.entity_id, sum(-t.amount_cents)::bigint as overhead_cents
  from bank_tx_lines t
  join categories c on c.id = t.category_id and c.kind = 'cost'
  left join import_batches b on b.id = t.batch_id
 where t.truck_id is null and not t.is_personal and b.voided_at is null
   and c.pnl_bucket not in ('owner_pay','driver_pay')
 group by 1, 2;

create view truck_month_pnl_alloc with (security_invoker = true) as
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

create view entity_month_pnl with (security_invoker = true) as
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

create view owner_recovery with (security_invoker = true) as
with months as (select distinct month from truck_month_pnl),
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

create view person_month_cost with (security_invoker = true) as
with m as (
  select s.person_id, app.month_of(s.period_end) as month,
         sum(s.gross_cents)::bigint gross_cents, sum(s.pay_cents)::bigint pay_cents,
         sum(s.deductions_cents)::bigint deductions_cents, sum(s.additions_cents)::bigint additions_cents, sum(s.net_cents)::bigint net_cents
    from settlements s where s.status <> 'void'
   group by 1, 2
)
select m.*,
       (select coalesce(sum(amount_cents), 0)::bigint from person_ledger pl where pl.person_id = m.person_id
         and pl.ts <= (m.month + interval '1 month' - interval '1 day')::date) as ledger_balance_cents
  from m;

create view person_ledger_running with (security_invoker = true) as
select pl.*, (sum(amount_cents) over (partition by person_id order by ts, id))::bigint as balance_cents
  from person_ledger pl;

create view cash_vs_booked with (security_invoker = true) as
with booked as (
  select entity_id, app.month_of(pu_date) as month, sum(revenue_cents) booked_cents from valid_loads group by 1, 2
), cash as (
  select t.entity_id, app.month_of(t.posted_date) as month, sum(t.amount_cents) cash_cents
    from bank_tx_lines t join categories c on c.id = t.category_id and c.kind = 'revenue'
    left join import_batches b on b.id = t.batch_id
   where t.entity_id is not null and b.voided_at is null group by 1, 2
), keys as (select entity_id, month from booked union select entity_id, month from cash)
select k.entity_id, k.month, coalesce(b.booked_cents, 0)::bigint booked_cents, coalesce(c.cash_cents, 0)::bigint cash_cents,
       (coalesce(b.booked_cents, 0) - coalesce(c.cash_cents, 0))::bigint as uncollected_cents
  from keys k left join booked b using (entity_id, month) left join cash c using (entity_id, month);

create view invoice_balances with (security_invoker = true) as
with lines as (select invoice_id, sum(amount_cents) total from invoice_lines group by 1),
     paid as (select invoice_id, sum(amount_cents) paid from payment_allocations group by 1)
select i.id invoice_id, i.org_id, i.entity_id, i.customer_id, i.invoice_number, i.issue_date, i.due_date, i.status,
       coalesce(l.total, 0)::bigint total_cents,
       coalesce(p.paid, 0)::bigint paid_cents,
       (coalesce(l.total, 0) - coalesce(p.paid, 0))::bigint as balance_cents,
       greatest(current_date - i.due_date, 0) days_overdue,
       case when i.status = 'void' then 'void'
            when i.status = 'draft' then 'draft'
            when coalesce(p.paid, 0) >= coalesce(l.total, 0) then 'paid'
            when coalesce(p.paid, 0) > 0 then 'partial'
            when current_date > i.due_date then 'overdue'
            else 'sent' end display_status
  from invoices i left join lines l on l.invoice_id = i.id left join paid p on p.invoice_id = i.id;

create view load_revenue_status with (security_invoker = true) as
select l.id load_id,
       case when l.status like 'canceled%' and l.revenue_cents = 0 then 'none'
            when exists (select 1 from invoice_lines il join invoice_balances b on b.invoice_id = il.invoice_id
                          where il.load_id = l.id and b.display_status = 'paid') then 'final'
            when l.source = 'relay' and l.rate_verified and l.invoice_ref is not null then 'final'
            when l.dispatch_status in ('delivered','completed') or l.batch_id is not null then 'pending'
            else 'estimated' end as revenue_status,
       (select il.invoice_id from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void' limit 1) invoice_id
  from loads l;

create view load_profit with (security_invoker = true) as
with fuel as (
  select truck_id, month, fuel_cents, coalesce(nullif(loaded_miles, 0), miles) miles from truck_month_pnl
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
  join load_pay lp on lp.load_id = l.id
  left join bank b on b.load_id = l.id
  left join fuel f on f.truck_id = l.truck_id and f.month = app.month_of(l.pu_date)
  left join load_revenue_status rs on rs.load_id = l.id;

-- A split payment has been dealt with: it no longer waits in the "uncategorized" queue
create view q_uncategorized_bank with (security_invoker = true) as
select t.*, a.nickname as account_name from bank_tx t join bank_accounts a on a.id = t.account_id
  left join import_batches b on b.id = t.batch_id
 where t.category_id is null and b.voided_at is null
   and not exists (select 1 from bank_tx_splits s where s.bank_tx_id = t.id);

-- ═════════════ 5. new reports ═════════════
-- IFTA is filed per company (USDOT). Fuel or miles not linked to a truck stay visible with no company.
create view ifta_by_truck with (security_invoker = true) as
with miles as (
  select date_trunc('quarter', m.period_start)::date quarter, m.truck_id, upper(m.state) state, sum(m.miles) miles
    from eld_miles m left join import_batches b on b.id = m.batch_id where b.voided_at is null group by 1, 2, 3
), gallons as (
  select date_trunc('quarter', (f.ts at time zone 'America/Chicago'))::date quarter, f.truck_id, upper(f.state) state, sum(f.tractor_gal) gallons
    from fuel_tx f left join import_batches b on b.id = f.batch_id
   where f.tractor_gal is not null and f.state is not null and b.voided_at is null group by 1, 2, 3
), keys as (select quarter, truck_id, state from miles union select quarter, truck_id, state from gallons)
select k.quarter, t.entity_id, e.short_name entity, e.usdot, k.truck_id, t.unit_no, k.state,
       coalesce(m.miles, 0) miles, coalesce(g.gallons, 0) gallons
  from keys k
  left join miles m on m.quarter = k.quarter and m.state = k.state and m.truck_id = k.truck_id
  left join gallons g on g.quarter = k.quarter and g.state = k.state and g.truck_id is not distinct from k.truck_id
  left join trucks t on t.id = k.truck_id left join entities e on e.id = t.entity_id;

create view ifta_by_entity with (security_invoker = true) as
select quarter, entity_id, entity, usdot, state, sum(miles) miles, sum(gallons) gallons from ifta_by_truck group by 1, 2, 3, 4, 5;

create or replace view ifta_by_state with (security_invoker = true) as
select quarter, state, sum(miles) miles, sum(gallons) gallons from ifta_by_truck group by 1, 2;

-- Month-end bridge from booked revenue (pickup date) to delivered revenue to cash in the bank:
--   booked + in transit at start − in transit at end = delivered;  delivered − cash = change in what customers owe
create view month_in_transit_bridge with (security_invoker = true) as
with ld as (
  select l.entity_id, l.pu_date, l.revenue_cents,
         case when l.dispatch_status in ('delivered','completed') then
                greatest(l.pu_date, coalesce(
                  (select (s.arrived_at at time zone 'America/Chicago')::date from load_stops s
                    where s.load_id = l.id and s.kind = 'delivery' order by s.seq desc limit 1),
                  (l.delivered_at at time zone 'America/Chicago')::date, l.del_date, l.pu_date))
              else 'infinity'::date end as delivered_on
    from valid_loads l where l.pu_date is not null
), months as (
  select entity_id, app.month_of(pu_date) as month from ld
  union select entity_id, app.month_of(delivered_on) from ld where delivered_on < 'infinity'
  union select entity_id, month from cash_vs_booked
), b as (
  select m.entity_id, m.month,
         coalesce(sum(ld.revenue_cents) filter (where app.month_of(ld.pu_date) = m.month), 0)::bigint booked_cents,
         coalesce(sum(ld.revenue_cents) filter (where ld.pu_date < m.month and ld.delivered_on >= m.month), 0)::bigint in_transit_start_cents,
         coalesce(sum(ld.revenue_cents) filter (where ld.pu_date < m.month + interval '1 month' and ld.delivered_on >= m.month + interval '1 month'), 0)::bigint in_transit_end_cents,
         (count(*) filter (where ld.pu_date < m.month + interval '1 month' and ld.delivered_on >= m.month + interval '1 month'))::int in_transit_end_loads
    from months m left join ld on ld.entity_id = m.entity_id group by 1, 2
)
select b.entity_id, b.month, b.booked_cents, b.in_transit_start_cents, b.in_transit_end_cents, b.in_transit_end_loads,
       b.booked_cents + b.in_transit_start_cents - b.in_transit_end_cents as delivered_cents,
       coalesce(c.cash_cents, 0) cash_cents,
       b.booked_cents + b.in_transit_start_cents - b.in_transit_end_cents - coalesce(c.cash_cents, 0) as receivable_change_cents
  from b left join cash_vs_booked c on c.entity_id = b.entity_id and c.month = b.month;

-- How each broker pays (invoices issued in the last 365 days)
create view broker_scorecard with (security_invoker = true) as
with inv as (
  select b.*, (select max(p.received_on) from payment_allocations a join customer_payments p on p.id = a.payment_id where a.invoice_id = b.invoice_id) last_paid
    from invoice_balances b where b.status = 'sent' and b.issue_date > current_date - 365
), i as (
  select customer_id, count(*)::int invoices, count(*) filter (where display_status = 'paid')::int invoices_paid,
         round(avg(last_paid - issue_date) filter (where display_status = 'paid'), 1) avg_days_to_pay,
         round(avg(greatest(last_paid - due_date, 0)) filter (where display_status = 'paid'), 1) avg_days_late,
         round(100.0 * count(*) filter (where display_status = 'paid' and last_paid <= due_date) / nullif(count(*) filter (where display_status = 'paid'), 0), 1) paid_on_time_pct,
         coalesce(sum(balance_cents) filter (where balance_cents > 0), 0)::bigint open_cents,
         coalesce(sum(balance_cents) filter (where balance_cents > 0 and days_overdue > 0), 0)::bigint overdue_cents
    from inv group by 1
), l as (
  select customer_id, count(*)::int loads, sum(revenue_cents)::bigint revenue_cents,
         count(*) filter (where rate_con_cents > revenue_cents or short_pay_reason is not null)::int short_pay_loads,
         coalesce(sum(rate_con_cents - revenue_cents) filter (where rate_con_cents > revenue_cents), 0)::bigint short_pay_cents
    from valid_loads where customer_id is not null and pu_date > current_date - 365 group by 1
)
select c.id customer_id, c.name, c.mc, c.payment_terms_days, c.fmcsa_status, c.fmcsa_checked_at,
       coalesce(l.loads, 0) loads, coalesce(l.revenue_cents, 0) revenue_cents,
       coalesce(i.invoices, 0) invoices, coalesce(i.invoices_paid, 0) invoices_paid, i.avg_days_to_pay, i.avg_days_late, i.paid_on_time_pct,
       coalesce(i.open_cents, 0) open_cents, coalesce(i.overdue_cents, 0) overdue_cents,
       coalesce(l.short_pay_loads, 0) short_pay_loads, coalesce(l.short_pay_cents, 0) short_pay_cents
  from customers c left join i on i.customer_id = c.id left join l on l.customer_id = c.id
 where c.active and (i.customer_id is not null or l.customer_id is not null);

-- ═════════════ 6. settlements ═════════════
-- How much of a recurring cost has been deducted so far (a split team's deduction counts once)
create view recurring_cost_taken with (security_invoker = true) as
select sl.recurring_cost_id,
       round(sum(case when s.team_split then sl.amount_cents / 2.0 else sl.amount_cents end))::bigint taken_cents
  from settlement_lines sl join settlements s on s.id = sl.settlement_id
 where sl.recurring_cost_id is not null and sl.type = 'deduction' and s.status <> 'void' and coalesce(sl.confirm_state, 'confirmed') <> 'waived'
 group by 1;

-- A team shares pay and costs, but what one person still owes from an earlier settlement is theirs alone
create or replace function app.recalc_settlement(p_id bigint) returns void
language plpgsql as $$
declare s settlements; ded bigint; own bigint; add_ bigint;
begin
  select * into s from settlements where id = p_id;
  if s.status not in ('draft', 'reviewed') then raise exception 'Only draft or reviewed settlements can change'; end if;
  select coalesce(sum(amount_cents) filter (where type = 'deduction' and coalesce(confirm_state, 'confirmed') <> 'waived'), 0),
         coalesce(sum(amount_cents) filter (where type = 'deduction' and coalesce(confirm_state, 'confirmed') <> 'waived' and origin = 'carryover'), 0),
         coalesce(sum(amount_cents) filter (where type = 'addition'), 0)
    into ded, own, add_ from settlement_lines where settlement_id = p_id;
  update settlements
     set deductions_cents = ded, additions_cents = add_,
         net_cents = case when team_split then round((pay_cents + add_ - (ded - own)) / 2.0) - own else pay_cents + add_ - ded end,
         status = 'draft'   -- any change sends it back for review
   where id = p_id;
end $$;

-- Approval writes the ledger: escrow held, carryover collected, and a negative net to collect next time. Voiding takes it back.
create or replace function app.settlement_ledger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status <> 'approved' then
    insert into person_ledger (org_id, person_id, ts, type, amount_cents, settlement_id, origin, note)
    select new.org_id, new.person_id, new.period_end, 'repayment', -sl.amount_cents, new.id, 'carryover', 'Collected on settlement #' || new.id
      from settlement_lines sl where sl.settlement_id = new.id and sl.origin = 'carryover' and coalesce(sl.confirm_state, 'confirmed') <> 'waived';
    insert into person_ledger (org_id, person_id, ts, type, amount_cents, settlement_id, origin, note)
    select new.org_id, new.person_id, new.period_end, 'deposit',
           -(case when new.team_split then round(sl.amount_cents / 2.0) else sl.amount_cents end)::bigint, new.id, 'escrow', sl.label || ' held on settlement #' || new.id
      from settlement_lines sl join recurring_costs rc on rc.id = sl.recurring_cost_id and rc.target_cap_cents is not null
     where sl.settlement_id = new.id and sl.type = 'deduction' and coalesce(sl.confirm_state, 'confirmed') <> 'waived';
    if new.net_cents < 0 then
      insert into person_ledger (org_id, person_id, ts, type, amount_cents, settlement_id, origin, note)
      values (new.org_id, new.person_id, new.period_end, 'adjustment', -new.net_cents, new.id, 'carryover', 'Settlement #' || new.id || ' was negative; carried to the next one');
    end if;
  elsif new.status = 'void' and old.status <> 'void' then
    delete from person_ledger where settlement_id = new.id and origin is not null;
  end if;
  return null;
end $$;
create trigger settlements_ledger after update of status on settlements for each row execute function app.settlement_ledger();

-- ═════════════ truck performance cache ═════════════
create or replace function app.refresh_truck_performance(p_days int) returns int language plpgsql as $$
declare n int;
begin
  delete from truck_performance_cache where org_id = app.org_id() and days = p_days;
  insert into truck_performance_cache (days, truck_id, row_data) select p_days, p.truck_id, to_jsonb(p) from app.truck_performance(p_days) p;
  get diagnostics n = row_count;
  return n;
end $$;
-- Cached numbers when they are under 45 minutes old and you may see company finances; otherwise worked out live
-- with your own permissions, so the cache never shows more than the live version would.
create or replace function app.truck_performance_cached(p_days int) returns table (
  truck_id bigint, unit_no text, entity_id bigint, loads int, revenue_cents bigint, profit_cents bigint, loaded_miles numeric,
  deadhead_miles numeric, deadhead_pct numeric, busy_days int, utilization_pct numeric, profit_per_day_cents bigint,
  revenue_per_mile_cents bigint, on_time_pct numeric, stops_measured int)
language plpgsql stable as $$
#variable_conflict use_column
begin
  if exists (select 1 from truck_performance_cache c where c.days = p_days and c.computed_at > now() - interval '45 minutes') then
    return query select r.* from truck_performance_cache c cross join lateral jsonb_to_record(c.row_data) as r(
        truck_id bigint, unit_no text, entity_id bigint, loads int, revenue_cents bigint, profit_cents bigint, loaded_miles numeric,
        deadhead_miles numeric, deadhead_pct numeric, busy_days int, utilization_pct numeric, profit_per_day_cents bigint,
        revenue_per_mile_cents bigint, on_time_pct numeric, stops_measured int) where c.days = p_days;
  else
    return query select * from app.truck_performance(p_days);
  end if;
end $$;
do $$
declare src text := pg_get_functiondef('app.suggest_trucks(bigint)'::regprocedure);
begin
  if position('app.truck_performance(90)' in src) = 0 then raise exception 'suggest_trucks changed; update this migration'; end if;
  execute replace(src, 'app.truck_performance(90)', 'app.truck_performance_cached(90)');
end $$;

-- ═════════════ 7. permissions ═════════════
grant select on load_payees, bank_tx_lines, load_pay, truck_month_pnl, month_overhead, truck_month_pnl_alloc, entity_month_pnl, owner_recovery,
  person_month_cost, person_ledger_running, cash_vs_booked, invoice_balances, load_revenue_status, load_profit, q_uncategorized_bank,
  ifta_by_truck, ifta_by_entity, ifta_by_state, month_in_transit_bridge, broker_scorecard, recurring_cost_taken to abn_app;

-- Postgres lets everyone run new functions by default, which silently undid the earlier "revoke … from abn_app" lines.
revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to abn_app;
revoke execute on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from abn_app;
revoke execute on function app.seed_org(bigint), app.seed_org_base(bigint) from abn_app;

-- ABN AI's queries run as this role: it can only read, only these tables, and row-level security still applies.
-- It can't sign in; the web app switches to it inside a read-only transaction.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'abn_ai') then create role abn_ai nologin; end if;
end $$;
grant abn_ai to abn_app with inherit false, set true;
grant usage on schema public, app to abn_ai;
grant select on
  entities, trucks, trailers, people, pay_tiers, person_pay_overrides, truck_assignments, fuel_cards, recurring_costs, bank_accounts,
  categories, vendors, profit_targets, settings, import_batches, loads, fuel_tx, fuel_statements, bank_tx, bank_tx_splits, toll_tx, eld_miles,
  gps_positions, settlements, settlement_lines, person_ledger, alerts, customers, load_stops, load_events, load_expenses, documents,
  invoices, invoice_lines, customer_payments, payment_allocations, facilities, shops, maintenance_plans, service_records, insights,
  truck_performance_cache to abn_ai;
do $$
declare v text;
begin
  for v in select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'v' and relname <> 'ai_inbox_open' loop
    execute format('grant select on %I to abn_ai', v);
  end loop;
end $$;
grant execute on function app.uid(), app.org_id(), app.person_id(), app.can(text[]), app.my_load_ids(), app.my_truck_ids(), app.setting_num(bigint, text, numeric),
  app.month_of(date), app.miles(numeric, numeric, numeric, numeric), app.monthly_equiv(bigint, text, date, date), app.pay_percent(bigint, date, bigint),
  app.pay_terms(bigint, date, bigint), app.pay_for_load(bigint, date, bigint, bigint, numeric), app.assignment_on(bigint, date),
  app.truck_performance(int), app.truck_performance_cached(int) to abn_ai;
