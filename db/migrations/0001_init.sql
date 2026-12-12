-- ABN Fleet Ledger — core schema
-- Money is always bigint cents. Timestamps are timestamptz (UTC).
-- Works on plain Postgres 15+ and on Supabase Postgres.

create extension if not exists btree_gist;

create schema if not exists app;

-- ───────────────────────── session helpers ─────────────────────────
-- The web app and the importers set `app.user_id` at the start of every
-- transaction. RLS policies and audit triggers read it from here.

create or replace function app.uid() returns bigint
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::bigint
$$;

-- ───────────────────────── users ─────────────────────────
create table users (
  id            bigint generated always as identity primary key,
  name          text not null,
  email         text not null unique,
  password_hash text,
  role          text not null check (role in ('admin','owner','bookkeeper','viewer')),
  active        boolean not null default true,
  last_sign_in  timestamptz,
  sessions_revoked_at timestamptz,          -- "force sign-out"
  viewer_from   date, viewer_to date,       -- scope for the CPA viewer role
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create or replace function app.role() returns text
language sql stable security definer set search_path = public as $$
  select role from users where id = app.uid() and active
$$;

create or replace function app.has_role(variadic roles text[]) returns boolean
language sql stable as $$
  select coalesce(app.role() = any(roles), false)
$$;

-- Standard audit columns, added to every business table below.
create or replace function app.touch() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.created_by := coalesce(new.created_by, app.uid());
  end if;
  new.updated_at := now();
  new.updated_by := app.uid();
  return new;
end $$;

-- ───────────────────────── 7.1 master data ─────────────────────────
create table entities (
  id           bigint generated always as identity primary key,
  name         text not null unique,
  short_name   text not null unique,
  usdot text, mc text, address text, phone text,
  tonu_enabled boolean not null default false,
  active       boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

create table trucks (
  id                  bigint generated always as identity primary key,
  unit_no             text not null unique,
  entity_id           bigint not null references entities,
  ownership           text not null check (ownership in ('company','owner_op')),
  vin text, year int, make text, model text, plate text, plate_state text,
  tank_capacity_gal   numeric(7,2) not null check (tank_capacity_gal > 0),
  eld_device_id       text unique,
  gps_device_id       text unique,           -- Traccar / tracker id, connected later
  in_service_date     date not null,
  out_of_service_date date,
  active              boolean not null default true,
  notes text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (out_of_service_date is null or out_of_service_date >= in_service_date)
);

create table trailers (
  id        bigint generated always as identity primary key,
  number    text not null unique,
  type      text not null check (type in ('reefer','dry','other')),
  owned_by  text not null check (owned_by in ('company','owner_op','leased')),
  truck_id  bigint references trucks,
  active    boolean not null default true,
  notes text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

create table people (
  id         bigint generated always as identity primary key,
  full_name  text not null,
  aliases    text[] not null default '{}',
  phone text, email text,
  role       text not null check (role in ('driver','owner')),
  entity_id  bigint not null references entities,
  hire_date  date not null,
  end_date   date,
  active     boolean not null default true,
  notes text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (end_date is null or end_date >= hire_date)
);
create index people_aliases_gin on people using gin (aliases);

create table pay_tiers (
  id         bigint generated always as identity primary key,
  code       text not null unique,
  label      text not null,
  role       text not null check (role in ('driver','owner')),
  percent    numeric(5,2) not null check (percent > 0 and percent <= 100),
  team_model text not null check (team_model in ('none','owner_split_50','driver_independent')),
  effective_date date not null default '2000-01-01',
  active     boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

create table person_pay_overrides (
  id         bigint generated always as identity primary key,
  person_id  bigint not null references people,
  percent    numeric(5,2) not null check (percent > 0 and percent <= 100),
  start_date date not null,
  end_date   date,
  reason     text not null,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  exclude using gist (person_id with =, daterange(start_date, end_date, '[]') with &&)
);

create table truck_assignments (
  id          bigint generated always as identity primary key,
  truck_id    bigint not null references trucks,
  person_id   bigint not null references people,
  seat        text not null check (seat in ('solo','team_a','team_b')),
  pay_tier_id bigint not null references pay_tiers,
  start_date  date not null,
  end_date    date,                                  -- null = current
  notes text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (end_date is null or end_date >= start_date),
  -- one person can't be on two trucks at once
  exclude using gist (person_id with =, daterange(start_date, end_date, '[]') with &&),
  -- one seat on a truck can't be held twice at once
  exclude using gist (truck_id with =, seat with =, daterange(start_date, end_date, '[]') with &&)
);

-- At most two people on a truck at a time, and solo excludes team seats.
create or replace function app.check_truck_capacity() returns trigger
language plpgsql as $$
declare n int; has_solo boolean; has_team boolean;
begin
  select count(*),
         bool_or(seat = 'solo'),
         bool_or(seat <> 'solo')
    into n, has_solo, has_team
    from truck_assignments a
   where a.truck_id = new.truck_id
     and daterange(a.start_date, a.end_date, '[]') && daterange(new.start_date, new.end_date, '[]');
  if n > 2 then
    raise exception 'Truck already has two people assigned in that date range';
  end if;
  if has_solo and has_team then
    raise exception 'A truck cannot have a solo seat and team seats at the same time';
  end if;
  return new;
end $$;

create constraint trigger truck_assignments_capacity
  after insert or update on truck_assignments
  deferrable initially deferred
  for each row execute function app.check_truck_capacity();

create table fuel_cards (
  id         bigint generated always as identity primary key,
  provider   text not null check (provider in ('TCS','Mudflap','Other')),
  last4      text not null check (last4 ~ '^[0-9A-Za-z]{4}$'),
  label      text,
  truck_id   bigint references trucks,
  person_id  bigint references people,
  start_date date not null,
  end_date   date,
  status     text not null default 'active' check (status in ('active','lost','closed')),
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (end_date is null or end_date >= start_date),
  check (status = 'active' or end_date is not null),
  exclude using gist (provider with =, last4 with =, daterange(start_date, end_date, '[]') with &&)
);

create table recurring_costs (
  id           bigint generated always as identity primary key,
  truck_id     bigint not null references trucks,
  person_id    bigint references people,
  type         text not null check (type in ('truck_payment','insurance','ifta_eld','trailer_rent','permit','other')),
  amount_cents bigint not null check (amount_cents >= 0),
  frequency    text not null check (frequency in ('per_period','monthly','annual','one_time')),
  charge_to    text not null check (charge_to in ('company','owner')),
  start_date   date not null,
  end_date     date,
  replaces_id  bigint references recurring_costs,     -- amount changes end the old row and start a new one
  notes text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (end_date is null or end_date >= start_date)
);

create table bank_accounts (
  id          bigint generated always as identity primary key,
  institution text not null,
  nickname    text not null,
  last4       text not null,
  entity_id   bigint references entities,
  kind        text not null check (kind in ('checking','savings','credit_card','fuel_card')),
  is_business boolean not null default true,
  import_format text not null default 'generic'
              check (import_format in ('generic','wells_fargo','bank_of_america','chase','amex')),
  active      boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (institution, last4)
);

create table categories (
  id             bigint generated always as identity primary key,
  name           text not null unique,
  parent_id      bigint references categories,
  kind           text not null check (kind in ('revenue','cost','transfer','personal','ignore')),
  pnl_bucket     text check (pnl_bucket in ('revenue','owner_pay','driver_pay','fuel','truck_payment',
                   'insurance','repairs','tolls_eld_other','trailer','overhead')),
  deductible_pct numeric(5,2) not null default 100,
  active         boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

create table category_rules (
  id          bigint generated always as identity primary key,
  pattern     text not null,
  match_field text not null default 'description' check (match_field in ('description','payee')),
  category_id bigint not null references categories,
  truck_id    bigint references trucks,
  entity_id   bigint references entities,
  is_personal boolean not null default false,
  priority    int not null default 100,
  active      boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

-- Known vendors (used by bank rule B1 together with the roster)
create table vendors (
  id        bigint generated always as identity primary key,
  name      text not null unique,
  aliases   text[] not null default '{}',
  category_id bigint references categories,
  active    boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

create table profit_targets (
  id               bigint generated always as identity primary key,
  entity_id        bigint references entities,       -- null = all companies
  month            date not null check (extract(day from month) = 1),
  target_net_cents bigint not null,
  basis            text,                             -- how the target was worked out
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create unique index profit_targets_one on profit_targets (coalesce(entity_id, 0), month);

create table alert_rule_settings (
  rule_code text primary key,
  name      text not null,
  description text not null,
  enabled   boolean not null default true,
  severity  text not null check (severity in ('low','med','high')),
  params    jsonb not null default '{}',
  updated_at timestamptz, updated_by bigint, created_at timestamptz, created_by bigint
);

-- Key/value settings (pay period, overhead method, …)
create table settings (
  key   text primary key,
  value jsonb not null,
  updated_at timestamptz, updated_by bigint, created_at timestamptz, created_by bigint
);

-- Month close (§11.9). Corrections after a close show up as adjustments.
create table month_locks (
  month     date primary key check (extract(day from month) = 1),
  locked_at timestamptz not null default now(),
  locked_by bigint references users
);

-- ───────────────────────── 7.2 transactional data ─────────────────────────
create table import_batches (
  id           bigint generated always as identity primary key,
  source       text not null,
  filename     text not null,
  sha256       text not null unique,
  account_id   bigint references bank_accounts,
  period_start date, period_end date,
  row_count int not null default 0, inserted int not null default 0,
  duplicates int not null default 0, errors int not null default 0,
  error_rows   jsonb not null default '[]',
  stored_path  text,                                -- raw file kept outside git
  imported_at  timestamptz not null default now(),
  imported_by  bigint references users,
  voided_at    timestamptz, voided_by bigint references users, void_reason text
);

create table loads (
  id            bigint generated always as identity primary key,
  batch_id      bigint references import_batches,
  source        text not null check (source in ('relay','abn_manual','broker')),
  entity_id     bigint not null references entities,
  truck_id      bigint references trucks,
  trip_id       text not null,
  load_id       text not null default '',
  load_count_in_trip int,
  pu_date date, del_date date,
  origin_city text, origin_state text, dest_city text, dest_state text,
  loaded_miles  numeric(9,1),
  revenue_cents bigint not null default 0 check (revenue_cents >= 0),
  status        text not null check (status in ('completed','tonu','canceled_paid','canceled_unpaid')),
  rate_verified boolean not null default false,
  invoice_ref   text,
  dispatched_name text,
  person_id     bigint references people,
  corrects_id   bigint references loads,             -- corrections are new rows
  raw           jsonb,
  created_at timestamptz not null default now(), created_by bigint,
  updated_at timestamptz, updated_by bigint,
  unique (source, trip_id, load_id)
);
create index loads_truck_date on loads (truck_id, pu_date);

create table fuel_tx (
  id          bigint generated always as identity primary key,
  batch_id    bigint references import_batches,
  provider    text not null,
  card_last4  text not null,
  ts          timestamptz not null,
  merchant text, city text, state text,
  lat numeric(9,6), lon numeric(9,6),
  product     text not null check (product in ('diesel','def','reefer','cash_advance','other')),
  gallons     numeric(9,3),
  unit_price_cents bigint,
  amount_cents bigint not null,
  odometer    numeric,
  truck_id    bigint references trucks,
  person_id   bigint references people,
  raw         jsonb,
  created_at timestamptz not null default now(), created_by bigint,
  updated_at timestamptz, updated_by bigint,
  unique (provider, card_last4, ts, amount_cents, product)
);
create index fuel_tx_truck_ts on fuel_tx (truck_id, ts);

-- Provider statement totals ("Total Amount Due") — the fuel deduction source (§8.2)
create table fuel_statements (
  id           bigint generated always as identity primary key,
  batch_id     bigint references import_batches,
  provider     text not null,
  card_last4   text not null,
  period_start date not null, period_end date not null,
  total_due_cents bigint not null,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (provider, card_last4, period_start, period_end)
);

create table bank_tx (
  id            bigint generated always as identity primary key,
  batch_id      bigint references import_batches,
  account_id    bigint not null references bank_accounts,
  posted_date   date not null,
  description   text not null,
  payee         text,
  amount_cents  bigint not null,                    -- negative = money out
  category_id   bigint references categories,
  entity_id     bigint references entities,
  truck_id      bigint references trucks,
  person_id     bigint references people,
  is_personal   boolean not null default false,
  categorized_by text check (categorized_by in ('rule','human')),
  rule_id       bigint references category_rules,
  note          text,
  raw           jsonb,
  created_at timestamptz not null default now(), created_by bigint,
  updated_at timestamptz, updated_by bigint,
  -- same-day identical rows (two $50 PrePass charges) are kept apart by seq
  seq           int not null default 1,
  unique (account_id, posted_date, amount_cents, description, seq)
);
create index bank_tx_uncat on bank_tx (posted_date) where category_id is null;

create table eld_miles (
  id           bigint generated always as identity primary key,
  batch_id     bigint references import_batches,
  truck_id     bigint not null references trucks,
  period_start date not null, period_end date not null,
  state        text not null,
  miles        numeric(10,1) not null check (miles >= 0),
  created_at timestamptz not null default now(), created_by bigint,
  unique (truck_id, period_start, period_end, state)
);

-- Live position feed. Empty until a GPS/ELD feed is connected (Phase 5).
create table gps_positions (
  id        bigint generated always as identity primary key,
  truck_id  bigint references trucks,
  device_id text not null,
  ts        timestamptz not null,
  lat       numeric(9,6) not null,
  lon       numeric(9,6) not null,
  speed_mph numeric(6,1),
  heading   numeric(5,1),
  odometer  numeric,
  source    text not null check (source in ('panda','traccar','other')),
  unique (device_id, ts)
);
create index gps_positions_truck_ts on gps_positions (truck_id, ts desc);

-- ───────────────────────── 7.3 settlements and ledger ─────────────────────────
create table settlements (
  id            bigint generated always as identity primary key,
  run_id        bigint,
  person_id     bigint not null references people,
  truck_id      bigint not null references trucks,
  entity_id     bigint not null references entities,
  period_start  date not null, period_end date not null,
  gross_cents   bigint not null default 0,
  tier_percent  numeric(5,2) not null,
  pay_cents     bigint not null default 0,
  additions_cents  bigint not null default 0,
  deductions_cents bigint not null default 0,
  net_cents     bigint not null default 0,
  status        text not null default 'draft' check (status in ('draft','reviewed','approved','paid','void')),
  prepared_by bigint references users, reviewed_by bigint references users,
  approved_by bigint references users, approved_at timestamptz,
  paid_at date, paid_method text,
  void_reason text, replaces_id bigint references settlements,
  document_url  text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

create table settlement_lines (
  id                bigint generated always as identity primary key,
  settlement_id     bigint not null references settlements on delete cascade,
  type              text not null check (type in ('load','deduction','addition')),
  load_id           bigint references loads,
  recurring_cost_id bigint references recurring_costs,
  label             text not null,
  amount_cents      bigint not null,
  tier_percent      numeric(5,2),                     -- for load lines (mid-period tier change)
  confirm_state     text check (confirm_state in ('pending','confirmed','waived')),
  note              text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

create table person_ledger (
  id            bigint generated always as identity primary key,
  person_id     bigint not null references people,
  ts            date not null,
  type          text not null check (type in ('deposit','advance','repayment','adjustment')),
  amount_cents  bigint not null,                      -- + company is owed, − company owes
  settlement_id bigint references settlements,
  alert_id      bigint,
  note          text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);

-- ───────────────────────── 7.4 system ─────────────────────────
create table alerts (
  id           bigint generated always as identity primary key,
  rule_code    text not null references alert_rule_settings,
  severity     text not null check (severity in ('low','med','high')),
  dedupe_key   text not null unique,                 -- re-running a rule never duplicates
  title        text not null,
  entity_id bigint references entities, truck_id bigint references trucks, person_id bigint references people,
  amount_cents bigint,
  period_start date, period_end date,
  evidence     jsonb not null default '{}',
  status       text not null default 'open' check (status in ('open','explained','confirmed')),
  note         text,
  closed_by    bigint references users, closed_at timestamptz,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (status = 'open' or (note is not null and length(trim(note)) > 0))
);
alter table person_ledger add foreign key (alert_id) references alerts;

create table alert_notes (
  id        bigint generated always as identity primary key,
  alert_id  bigint not null references alerts on delete cascade,
  user_id   bigint references users default app.uid(),
  body      text not null,
  created_at timestamptz not null default now()
);

create table audit_log (
  id         bigint generated always as identity primary key,
  ts         timestamptz not null default now(),
  user_id    bigint,
  table_name text not null,
  row_id     bigint,
  action     text not null,
  before     jsonb,
  after      jsonb
);
create index audit_log_row on audit_log (table_name, row_id);

-- ───────────────────────── triggers ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['entities','trucks','trailers','people','pay_tiers','person_pay_overrides',
    'truck_assignments','fuel_cards','recurring_costs','bank_accounts','categories','category_rules',
    'vendors','profit_targets','alert_rule_settings','settings','fuel_statements','settlements',
    'settlement_lines','person_ledger','alerts'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function app.touch()', t, t);
  end loop;
end $$;

create or replace function app.touch_users() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger users_touch before update on users for each row execute function app.touch_users();

create or replace function app.touch_updated() returns trigger language plpgsql as $$
begin new.updated_at := now(); new.updated_by := app.uid(); return new; end $$;
create trigger loads_touch before update on loads for each row execute function app.touch_updated();
create trigger fuel_tx_touch before update on fuel_tx for each row execute function app.touch_updated();
create trigger bank_tx_touch before update on bank_tx for each row execute function app.touch_updated();

create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare b jsonb; a jsonb;
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'password_hash' end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'password_hash' end;
  if tg_op = 'UPDATE' and b = a then return new; end if;
  insert into audit_log (user_id, table_name, row_id, action, before, after)
  values (app.uid(), tg_table_name, coalesce((a->>'id')::bigint, (b->>'id')::bigint), lower(tg_op), b, a);
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['users','entities','trucks','trailers','people','pay_tiers','person_pay_overrides',
    'truck_assignments','fuel_cards','recurring_costs','bank_accounts','categories','category_rules',
    'vendors','profit_targets','alert_rule_settings','settings','month_locks','bank_tx','loads',
    'settlements','settlement_lines','person_ledger','alerts','import_batches'] loop
    execute format('create trigger %I_audit after insert or update or delete on %I for each row execute function app.audit()', t, t);
  end loop;
end $$;

-- Raw data is immutable: imported columns can't change, only resolution fields.
create or replace function app.guard_raw() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'loads' and (new.trip_id, new.load_id, new.revenue_cents, new.pu_date, new.del_date, new.raw)
       is distinct from (old.trip_id, old.load_id, old.revenue_cents, old.pu_date, old.del_date, old.raw) then
    raise exception 'Imported load data is immutable; add a correction row instead';
  elsif tg_table_name = 'fuel_tx' and (new.card_last4, new.ts, new.amount_cents, new.gallons, new.raw)
       is distinct from (old.card_last4, old.ts, old.amount_cents, old.gallons, old.raw) then
    raise exception 'Imported fuel data is immutable';
  elsif tg_table_name = 'bank_tx' and (new.account_id, new.posted_date, new.amount_cents, new.description, new.raw)
       is distinct from (old.account_id, old.posted_date, old.amount_cents, old.description, old.raw) then
    raise exception 'Imported bank data is immutable';
  end if;
  return new;
end $$;
create trigger loads_guard before update on loads for each row execute function app.guard_raw();
create trigger fuel_tx_guard before update on fuel_tx for each row execute function app.guard_raw();
create trigger bank_tx_guard before update on bank_tx for each row execute function app.guard_raw();

-- Settlement status flow: approved/paid settlements can't be edited, only voided.
create or replace function app.guard_settlement() returns trigger language plpgsql as $$
begin
  if old.status in ('approved','paid') and new.status not in ('paid','void') then
    raise exception 'Approved settlements cannot be edited; void and issue a corrected one';
  end if;
  if old.status = 'void' then
    raise exception 'Void settlements are final';
  end if;
  if new.status = 'approved' and old.status <> 'approved' then
    if old.status <> 'reviewed' then raise exception 'Only reviewed settlements can be approved'; end if;
    if not app.has_role('admin','owner') then raise exception 'Only admin or owner can approve'; end if;
    new.approved_by := app.uid(); new.approved_at := now();
  end if;
  if app.role() = 'owner' and (new.gross_cents, new.pay_cents, new.deductions_cents, new.additions_cents, new.net_cents)
       is distinct from (old.gross_cents, old.pay_cents, old.deductions_cents, old.additions_cents, old.net_cents) then
    raise exception 'Owner can approve settlements but not change amounts';
  end if;
  return new;
end $$;
create trigger settlements_guard before update on settlements for each row execute function app.guard_settlement();

-- Alerts: a note is required to close; only admin/owner can close.
create or replace function app.guard_alert() returns trigger language plpgsql as $$
begin
  if new.status <> old.status then
    if not app.has_role('admin','owner') then raise exception 'Only admin or owner can close alerts'; end if;
    if new.status <> 'open' then new.closed_by := app.uid(); new.closed_at := now();
    else new.closed_by := null; new.closed_at := null; end if;
  end if;
  return new;
end $$;
create trigger alerts_guard before update on alerts for each row execute function app.guard_alert();
