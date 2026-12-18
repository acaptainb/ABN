-- Samsara: trucks' live position, odometer, engine faults, inspections and maintenance, read from the company's own Samsara account.
-- Read only: ABN never writes to Samsara. Nothing here changes profit, dispatch or ABN's own maintenance by itself:
-- Samsara's schedules and work orders sit next to ABN's, and a person copies one over when they want it in ABN.
set client_min_messages = warning;

-- ───────────── account and token ─────────────
create table samsara_accounts (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  label        text not null default 'Samsara',
  api_token    text not null check (length(api_token) between 20 and 400),
  active       boolean not null default true,
  status       text not null default 'new' check (status in ('new','ok','error','refused')),   -- refused = Samsara doesn't accept the token
  last_ok_at   timestamptz,
  last_error   text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, label)
);
select app.secure('samsara_accounts', '{settings.view,settings.edit,settings.manage}', '{settings.edit,settings.manage}');
-- the web app may set the token but never read it back (same as mailboxes.app_password)
revoke all on samsara_accounts from abn_app;
grant select (id, org_id, label, active, status, last_ok_at, last_error, created_at, created_by, updated_at, updated_by) on samsara_accounts to abn_app;
grant insert, update, delete on samsara_accounts to abn_app;

create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare b jsonb; a jsonb; hide text[] := array['password_hash','totp_secret','token_hash','app_password','api_token'];
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - hide end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - hide end;
  if tg_op = 'UPDATE' and b = a then return new; end if;
  insert into audit_log (org_id, user_id, table_name, row_id, action, before, after)
  values (coalesce((a->>'org_id')::bigint, (b->>'org_id')::bigint, app.org_id()), app.uid(), tg_table_name,
          coalesce((a->>'id')::bigint, (b->>'id')::bigint), lower(tg_op), b, a);
  return coalesce(new, old);
end $$;

-- Only the worker, running as the company's automation user, reads the token.
create or replace function app.samsara_token(p_id bigint) returns text
language sql stable security definer set search_path = public as $$
  select a.api_token from samsara_accounts a
   where a.id = p_id and a.org_id = app.org_id() and a.active and app.can('settings.manage')
     and coalesce(current_setting('app.worker', true), '') = '1'
$$;

-- One line per kind of data: where we stopped reading, and whether the token and the Samsara plan allow it.
create table samsara_feeds (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  account_id  bigint not null references samsara_accounts on delete cascade,
  feed        text not null,       -- vehicles, drivers, assignments, gps, odometer, faults, dvirs, defects, schedules, work_orders, hos
  cursor      text,
  status      text not null default 'new' check (status in ('new','ok','error','no_access')),
  last_run_at timestamptz,
  last_ok_at  timestamptz,
  last_error  text,
  items       bigint not null default 0,
  matched     text,                -- fingerprint of the confirmed matches this feed was read with; a change starts the feed again
  unique (account_id, feed)
);

-- ───────────── who is who ─────────────
create table samsara_vehicles (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  account_id   bigint not null references samsara_accounts on delete cascade,
  samsara_id   text not null,
  name         text,
  vin          text,
  plate        text,
  make         text, model text, year text,
  truck_id     bigint references trucks,
  match        text not null default 'none' check (match in ('none','suggested','confirmed','ignored')),
  match_reason text,                -- 'VIN', 'unit number', 'plate', 'chosen by hand', 'unmatched by hand'
  engine_odometer boolean not null default false,   -- the engine sends its own odometer, so Samsara's GPS odometer is never used
  last_seen_at timestamptz,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (account_id, samsara_id),
  check (match not in ('suggested','confirmed') or truck_id is not null)
);
create unique index samsara_vehicles_one_per_truck on samsara_vehicles (truck_id) where match = 'confirmed';

create table samsara_drivers (       -- name only: no licence number, phone or login name is kept
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  account_id   bigint not null references samsara_accounts on delete cascade,
  samsara_id   text not null,
  name         text,
  active       boolean not null default true,
  person_id    bigint references people,
  match        text not null default 'none' check (match in ('none','suggested','confirmed','ignored')),
  match_reason text,
  last_seen_at timestamptz,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (account_id, samsara_id),
  check (match not in ('suggested','confirmed') or person_id is not null)
);
create unique index samsara_drivers_one_per_person on samsara_drivers (person_id) where match = 'confirmed';

-- ───────────── what the trucks tell ─────────────
create table truck_faults (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  truck_id      bigint not null references trucks,
  source        text not null default 'samsara' check (source in ('samsara')),
  code          text not null,       -- 'SPN 3226 FMI 5' or 'P0100'
  description   text,
  lamps         text[] not null default '{}',    -- stop, warning, protect, emissions, check_engine
  severity      text not null default 'info' check (severity in ('info','warning','stop')),
  occurrences   int,
  first_seen_at timestamptz not null,
  last_seen_at  timestamptz not null,
  cleared_at    timestamptz,
  check (last_seen_at >= first_seen_at)
);
create unique index truck_faults_open on truck_faults (truck_id, source, code) where cleared_at is null;
create index truck_faults_recent on truck_faults (truck_id, last_seen_at desc);

create table truck_inspections (
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs default app.org_id(),
  source         text not null default 'samsara' check (source in ('samsara')),
  external_id    text not null,
  truck_id       bigint references trucks,
  trailer_name   text,
  person_id      bigint references people,
  driver_name    text,
  kind           text not null default 'unspecified' check (kind in ('pre_trip','post_trip','mechanic','unspecified')),
  done_at        timestamptz not null,
  result         text not null check (result in ('safe','unsafe','resolved')),
  odometer       numeric(10,1),
  updated_at     timestamptz,
  unique (org_id, source, external_id)
);
create index truck_inspections_truck on truck_inspections (truck_id, done_at desc);

create table inspection_defects (
  id                     bigint generated always as identity primary key,
  org_id                 bigint not null references orgs default app.org_id(),
  source                 text not null default 'samsara' check (source in ('samsara')),
  external_id            text not null,
  inspection_external_id text,
  truck_id               bigint references trucks,
  trailer_name           text,
  kind                   text,
  comment                text,
  reported_at            timestamptz not null,
  resolved_at            timestamptz,
  updated_at             timestamptz,
  unique (org_id, source, external_id)
);
create index inspection_defects_open on inspection_defects (truck_id) where resolved_at is null;

create table external_maintenance (
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs default app.org_id(),
  source         text not null default 'samsara' check (source in ('samsara')),
  what           text not null check (what in ('schedule','work_order')),
  external_id    text not null,
  truck_id       bigint references trucks,
  title          text not null,
  status         text,
  due_on         date,
  due_miles      numeric(10,1),
  due_hours      numeric(10,1),
  opened_on      date,
  closed_on      date,
  odometer       numeric(10,1),
  cost_cents     bigint check (cost_cents >= 0),       -- shown only; never part of ABN's profit until a person copies it
  shop           text,
  notes          text,
  copied_to      bigint references service_records on delete set null,
  updated_at     timestamptz,
  unique nulls not distinct (org_id, source, what, external_id, truck_id)
);
create index external_maintenance_truck on external_maintenance (truck_id, what);

create table driver_clocks (          -- hours of service left; filled only when the Samsara plan includes it
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs default app.org_id(),
  person_id      bigint not null references people,
  source         text not null default 'samsara' check (source in ('samsara')),
  duty_status    text,
  drive_left_min int, shift_left_min int, cycle_left_min int, break_in_min int,
  as_of          timestamptz not null,
  unique (person_id, source)
);

select app.secure('samsara_feeds',        '{settings.view,settings.edit,settings.manage}', '{settings.manage}');
select app.secure('samsara_vehicles',     '{settings.view,settings.edit,settings.manage,fleet.view,maintenance.view}', '{settings.edit,settings.manage,fleet.edit}');
select app.secure('samsara_drivers',      '{settings.view,settings.edit,settings.manage,drivers.view}', '{settings.edit,settings.manage,drivers.edit}');
select app.secure('truck_faults',         '{maintenance.view,fleet.view,dispatch.view}', '{settings.manage}');
select app.secure('truck_inspections',    '{maintenance.view,fleet.view,dispatch.view}', '{settings.manage}');
select app.secure('inspection_defects',   '{maintenance.view,fleet.view,dispatch.view}', '{settings.manage}');
select app.secure('external_maintenance', '{maintenance.view,fleet.view}', '{settings.manage,maintenance.edit}');
select app.secure('driver_clocks',        '{dispatch.view,drivers.view}', '{settings.manage}');
grant select, insert, update, delete on samsara_feeds, samsara_vehicles, samsara_drivers, truck_faults, truck_inspections, inspection_defects, external_maintenance, driver_clocks to abn_app;

do $$
declare t text;
begin
  foreach t in array array['samsara_accounts','samsara_vehicles','samsara_drivers'] loop
    execute format('create trigger %I before insert or update on %I for each row execute function app.touch()', t || '_touch', t);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function app.audit()', t || '_audit', t);
  end loop;
end $$;
-- a company can only point at its own trucks, people and accounts
create trigger samsara_feeds_org before insert or update on samsara_feeds for each row execute function app.check_org_refs('account_id:samsara_accounts');
create trigger samsara_vehicles_org before insert or update on samsara_vehicles for each row execute function app.check_org_refs('account_id:samsara_accounts','truck_id:trucks');
create trigger samsara_drivers_org before insert or update on samsara_drivers for each row execute function app.check_org_refs('account_id:samsara_accounts','person_id:people');
create trigger truck_faults_org before insert or update on truck_faults for each row execute function app.check_org_refs('truck_id:trucks');
create trigger truck_inspections_org before insert or update on truck_inspections for each row execute function app.check_org_refs('truck_id:trucks','person_id:people');
create trigger inspection_defects_org before insert or update on inspection_defects for each row execute function app.check_org_refs('truck_id:trucks');
create trigger external_maintenance_org before insert or update on external_maintenance for each row execute function app.check_org_refs('truck_id:trucks','copied_to:service_records');
create trigger driver_clocks_org before insert or update on driver_clocks for each row execute function app.check_org_refs('person_id:people');

-- ───────────── live positions ─────────────
alter table gps_positions drop constraint if exists gps_positions_source_check;
alter table gps_positions add constraint gps_positions_source_check check (source in ('panda','traccar','other','phone','samsara'));

revoke execute on all functions in schema app from public;
grant execute on function app.samsara_token(bigint) to abn_app;

-- live signals for open pages
do $$
declare t text;
begin
  foreach t in array array['truck_faults','truck_inspections','inspection_defects','external_maintenance','samsara_vehicles'] loop
    execute format('create trigger %I after insert or update or delete on %I for each row execute function app.live_notify(''fleet'')', t || '_live', t);
  end loop;
end $$;
