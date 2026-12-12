-- Phase 1: company accounts (orgs) + configurable roles and permissions.
-- Every business row belongs to one org. Permissions are strings like 'fleet.view'
-- stored on roles; the owner can edit them. Row-level security checks both.
set client_min_messages = warning;

-- ───────────── orgs ─────────────
create table orgs (
  id         bigint generated always as identity primary key,
  name       text not null,
  slug       text unique,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
insert into orgs (name, slug) values ('My company', 'default');   -- existing rows move here

-- ───────────── roles ─────────────
create table roles (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs,
  key         text not null,
  name        text not null,
  description text,
  is_owner    boolean not null default false,   -- owner: every permission, can't be locked out
  is_system   boolean not null default false,   -- built-in roles can be edited but not deleted
  perms       text[] not null default '{}',
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, key)
);

-- Catalog of permission areas and actions (shown in the role editor)
create table permission_catalog (
  area   text not null,
  action text not null,
  label  text not null,
  sort   int not null,
  primary key (area, action)
);
insert into permission_catalog (area, action, label, sort)
select a.area, x.action, a.label || ' — ' || x.action, a.sort * 10 + x.n
  from (values
    ('dashboard','Owner dashboard',1), ('fleet','Trucks, trailers, cards, fuel',2), ('drivers','Drivers and people',3),
    ('dispatch','Loads and dispatch',4), ('finance','Revenue, expenses, banks, targets',5),
    ('settlements','Driver pay and settlements',6), ('documents','Documents',7), ('alerts','Alerts',8),
    ('imports','Imports',9), ('reports','Reports',10), ('maintenance','Maintenance',11), ('ai','ABN AI',12),
    ('employees','Employees, users, roles',13), ('settings','Company settings',14), ('portal','Driver portal (own records)',15)
  ) a(area, label, sort)
  cross join (values ('view',1), ('create',2), ('edit',3), ('approve',4), ('manage',5)) x(action, n);

-- ───────────── users → org + role ─────────────
alter table users add column org_id bigint references orgs;
alter table users add column role_id bigint references roles;
alter table users add column person_id bigint references people;   -- drivers: link to their people record
update users set org_id = 1;
alter table users alter column org_id set not null;

-- ───────────── session helpers ─────────────
create or replace function app.org_id() returns bigint
language sql stable security definer set search_path = public as $$
  select org_id from users where id = app.uid() and active
$$;

create or replace function app.my_perms() returns text[]
language sql stable security definer set search_path = public as $$
  select case when r.is_owner then array(select area || '.' || action from permission_catalog) else r.perms end
    from users u join roles r on r.id = u.role_id
   where u.id = app.uid() and u.active
$$;

-- true when the signed-in user holds any of the given permissions
create or replace function app.can(variadic wanted text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r.is_owner or r.perms && wanted
                     from users u join roles r on r.id = u.role_id
                    where u.id = app.uid() and u.active), false)
$$;

-- kept for older code paths: owner role counts as 'admin' and 'owner'
create or replace function app.role() returns text
language sql stable security definer set search_path = public as $$
  select case when r.is_owner then 'admin' else r.key end
    from users u join roles r on r.id = u.role_id where u.id = app.uid() and u.active
$$;
create or replace function app.has_role(variadic roles text[]) returns boolean
language sql stable as $$
  select coalesce(app.role() = any(roles) or (app.role() = 'admin' and 'owner' = any(roles)), false)
$$;

-- ───────────── default data for a company ─────────────
create or replace function app.seed_org(p_org bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into roles (org_id, key, name, description, is_owner, is_system, perms) values
   (p_org, 'owner', 'Owner / Administrator', 'Everything, including employees, roles and settings', true, true, '{}'),
   (p_org, 'dispatcher', 'Dispatcher', 'Loads, drivers, truck availability, statuses, operational communication', false, true,
     '{dashboard.view,fleet.view,drivers.view,dispatch.view,dispatch.create,dispatch.edit,documents.view,documents.create,alerts.view,alerts.edit,maintenance.view,ai.view}'),
   (p_org, 'accountant', 'Accountant', 'Revenue, expenses, invoices, settlements, payments, financial reports', false, true,
     '{dashboard.view,fleet.view,drivers.view,dispatch.view,finance.view,finance.create,finance.edit,settlements.view,settlements.create,settlements.edit,imports.view,imports.create,reports.view,documents.view,documents.create,alerts.view,alerts.edit,alerts.create,ai.view}'),
   (p_org, 'fleet_manager', 'Fleet manager', 'Trucks, maintenance, inspections, repairs, vehicle documents, availability', false, true,
     '{dashboard.view,fleet.view,fleet.create,fleet.edit,fleet.manage,maintenance.view,maintenance.create,maintenance.edit,maintenance.manage,drivers.view,dispatch.view,documents.view,documents.create,documents.edit,alerts.view,ai.view}'),
   (p_org, 'driver', 'Driver', 'Own loads, instructions, documents, earnings and settlements only', false, true, '{portal.view}'),
   (p_org, 'viewer', 'Viewer (CPA)', 'Read-only financial reports', false, true, '{dashboard.view,finance.view,reports.view}')
  on conflict do nothing;

  insert into pay_tiers (org_id, code, label, role, percent, team_model) values
    (p_org, 'owner_std', 'Owner-operator (standard)', 'owner', 88.00, 'none'),
    (p_org, 'owner_team', 'Owner team (split 50/50)', 'owner', 88.00, 'owner_split_50'),
    (p_org, 'solo_std', 'Company driver, solo', 'driver', 30.00, 'none'),
    (p_org, 'team_std', 'Company driver, team', 'driver', 20.00, 'driver_independent')
  on conflict do nothing;

  insert into settings (org_id, key, value) values
    (p_org, 'pay_period_days', '7'), (p_org, 'pay_period_start_dow', '"monday"'),
    (p_org, 'overhead_method', '"miles"'), (p_org, 'timezone', '"America/Chicago"')
  on conflict do nothing;

  insert into categories (org_id, name, kind, pnl_bucket, deductible_pct) values
    (p_org,'Revenue','revenue','revenue',100), (p_org,'Fuel','cost','fuel',100), (p_org,'Truck Payment','cost','truck_payment',100),
    (p_org,'Truck Insurance','cost','insurance',100), (p_org,'Repairs & Maintenance','cost','repairs',100),
    (p_org,'Trailer Rent','cost','trailer',100), (p_org,'Tolls','cost','tolls_eld_other',100),
    (p_org,'ELD & Technology','cost','tolls_eld_other',100), (p_org,'Permits & IFTA','cost','tolls_eld_other',100),
    (p_org,'Driver Pay','cost','driver_pay',100), (p_org,'Owner-Operator Pay','cost','owner_pay',100),
    (p_org,'Office & Software','cost','overhead',100), (p_org,'Accounting & Legal','cost','overhead',100),
    (p_org,'Bank Fees','cost','overhead',100), (p_org,'Business Travel','cost','overhead',100), (p_org,'Meals','cost','overhead',50),
    (p_org,'Transfer Between Accounts','transfer',null,0), (p_org,'Personal','personal',null,0), (p_org,'Ignore','ignore',null,0)
  on conflict do nothing;

  insert into category_rules (org_id, pattern, match_field, category_id, priority)
  select p_org, r.pattern, 'description', c.id, r.priority
    from (values ('TCS','Fuel',10), ('MUDFLAP','Fuel',10), ('TESLA SUPERCHARGER','Fuel',10), ('PREPASS','Tolls',20),
                 ('BESTPASS','Tolls',20), ('BLUESTAR','ELD & Technology',20), ('DAT ','ELD & Technology',20), ('PANDA','ELD & Technology',20),
                 ('DRIVER ADVANTAGE','Truck Insurance',20), ('ZELLE','Driver Pay',50), ('MONEYGRAM','Driver Pay',50), ('PAYSEND','Driver Pay',50),
                 ('BASICBLOCK','Revenue',30), ('AMAZON','Revenue',40), ('AIRLINES','Business Travel',60), ('DELTA AIR','Business Travel',60),
                 ('UNITED AIR','Business Travel',60), ('AMERICAN AIR','Business Travel',60), ('SOUTHWEST','Business Travel',60),
                 ('WALMART','Meals',80), ('COSTCO','Meals',80), ('ONLINE TRANSFER','Transfer Between Accounts',15)) r(pattern, cat, priority)
    join categories c on c.name = r.cat and c.org_id = p_org
   where not exists (select 1 from category_rules x where x.org_id = p_org and x.pattern = r.pattern);

  insert into alert_rule_settings (org_id, rule_code, name, description, severity, params) values
    (p_org,'F1','Fill larger than tank','Single diesel fill larger than the truck''s tank capacity','high','{"tank_tolerance": 1.05}'),
    (p_org,'F2','MPG below baseline','Truck MPG below its own trailing baseline','low','{"mpg_drop_pct": 15, "baseline_weeks": 8, "escalate_after_weeks": 3}'),
    (p_org,'F3','Too many fills','Too many diesel fills in a short window','med','{"max_fills_24h": 2, "min_hours_between": 2}'),
    (p_org,'F4','Non-diesel on fuel card','Cash advance or non-fuel item on a fuel card','med','{}'),
    (p_org,'F5','Fill far from truck','Fill location far from the truck''s GPS position at that time','high','{"max_distance_mi": 25, "max_time_gap_min": 30}'),
    (p_org,'F6','Card on wrong truck','Card used while unassigned, on another truck, or after marked lost','high','{}'),
    (p_org,'M1','Miles with no load','ELD miles with no load','med','{"unloaded_miles": 150, "window_hours": 48}'),
    (p_org,'R1','Relay vs settlements','Load paid by Relay but in no settlement, or settled but not in Relay','med','{"grace_days": 21}'),
    (p_org,'R2','Paid to wrong person','Load settled to a person not assigned to that truck that day','med','{}'),
    (p_org,'R3','Unverified multi-load rate','Multi-load trip used without a verified rate','med','{}'),
    (p_org,'R4','Load in two settlements','Same load appears in two settlements','high','{}'),
    (p_org,'D1','Recurring deduction missing','Recurring deduction present last period, missing this period','high','{}'),
    (p_org,'D2','Owner cost not deducted','Owner-chargeable cost paid with no matching deduction','high','{"tolerance_pct": 2}'),
    (p_org,'B1','Unknown payee','Outgoing transfer to a payee not on the roster or vendor list','med','{"min_amount_cents": 20000}'),
    (p_org,'B2','Possible double payment','Same payee and amount within a few days','med','{"window_days": 5}'),
    (p_org,'B3','Large uncategorized','Large transaction left uncategorized','low','{"min_amount_cents": 100000, "age_days": 7}')
  on conflict do nothing;
end $$;

-- ───────────── org_id on every business table ─────────────
do $$
declare t text;
begin
  foreach t in array array['entities','trucks','trailers','people','pay_tiers','person_pay_overrides','truck_assignments',
    'fuel_cards','recurring_costs','bank_accounts','categories','category_rules','vendors','profit_targets',
    'alert_rule_settings','settings','month_locks','import_batches','loads','fuel_tx','fuel_statements','bank_tx',
    'eld_miles','gps_positions','settlements','settlement_lines','person_ledger','alerts','alert_notes','audit_log'] loop
    execute format('alter table %I add column org_id bigint references orgs', t);
    execute format('update %I set org_id = 1', t);
    execute format('alter table %I alter column org_id set not null', t);
    execute format('alter table %I alter column org_id set default app.org_id()', t);
    execute format('create index %I on %I (org_id)', t || '_org_idx', t);
  end loop;
end $$;
-- audit rows written by a trigger with no user (seeds) keep org 1 via the trigger below
alter table audit_log alter column org_id drop not null;

-- Unique keys become unique per company
do $$
declare c record;
begin
  for c in select con.conname, rel.relname, pg_get_constraintdef(con.oid) def
             from pg_constraint con join pg_class rel on rel.oid = con.conrelid
            where con.contype = 'u' and rel.relnamespace = 'public'::regnamespace
              and rel.relname not in ('users','orgs','roles','permission_catalog','schema_migrations') loop
    execute format('alter table %I drop constraint %I', c.relname, c.conname);
    execute format('alter table %I add constraint %I %s', c.relname, c.conname,
                   regexp_replace(c.def, '^UNIQUE \(', 'UNIQUE (org_id, '));
  end loop;
end $$;
drop index profit_targets_one;
create unique index profit_targets_one on profit_targets (org_id, coalesce(entity_id, 0), month);

-- Keys that were primary keys on their own
alter table settings drop constraint settings_pkey, add primary key (org_id, key);
alter table month_locks drop constraint month_locks_pkey, add primary key (org_id, month);
alter table alerts drop constraint alerts_rule_code_fkey;
alter table alert_rule_settings drop constraint alert_rule_settings_pkey, add primary key (org_id, rule_code);
alter table alerts add foreign key (org_id, rule_code) references alert_rule_settings (org_id, rule_code);

-- Existing users → roles of org 1
select app.seed_org(1);
update users u set role_id = r.id
  from roles r
 where r.org_id = u.org_id
   and r.key = case u.role when 'admin' then 'owner' when 'owner' then 'owner' when 'bookkeeper' then 'accountant' else 'viewer' end;
alter table users drop column role;
alter table users alter column role_id set not null;

-- ───────────── row-level security, rebuilt ─────────────
do $$
declare p record;
begin
  for p in select schemaname, tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on %I', p.policyname, p.tablename);
  end loop;
end $$;
drop function if exists app.policy(text, text[], text[]);

-- view: any of view_perms ('*' = everyone in the company); write: any of write_perms
create or replace function app.secure(t text, view_perms text[], write_perms text[]) returns void
language plpgsql as $$
begin
  execute format('alter table %I enable row level security', t);
  execute format('alter table %I force row level security', t);
  execute format($p$create policy %I on %I for select using (org_id = (select app.org_id()) and (%L = '{*}' or app.can(variadic %L::text[])))$p$,
                 t || '_read', t, view_perms, view_perms);
  execute format($p$create policy %I on %I for insert with check (org_id = (select app.org_id()) and app.can(variadic %L::text[]))$p$,
                 t || '_insert', t, write_perms);
  execute format($p$create policy %I on %I for update using (org_id = (select app.org_id()) and app.can(variadic %L::text[])) with check (org_id = (select app.org_id()))$p$,
                 t || '_update', t, write_perms);
  execute format($p$create policy %I on %I for delete using (org_id = (select app.org_id()) and app.can(variadic %L::text[]))$p$,
                 t || '_delete', t, write_perms);
end $$;

select app.secure('entities',            '{*}', '{settings.edit}');
select app.secure('settings',            '{*}', '{settings.edit}');
select app.secure('alert_rule_settings', '{*}', '{settings.edit,alerts.manage}');
select app.secure('trucks',              '{fleet.view,dispatch.view,finance.view,drivers.view,settlements.view,maintenance.view}', '{fleet.edit,fleet.create}');
select app.secure('trailers',            '{fleet.view,dispatch.view,finance.view,maintenance.view}', '{fleet.edit,fleet.create}');
select app.secure('truck_assignments',   '{fleet.view,dispatch.view,finance.view,drivers.view,settlements.view}', '{fleet.edit,drivers.edit,dispatch.edit}');
select app.secure('fuel_cards',          '{fleet.view,finance.view}', '{fleet.edit,fleet.create}');
select app.secure('recurring_costs',     '{fleet.view,finance.view,settlements.view}', '{fleet.edit,finance.edit}');
select app.secure('people',              '{drivers.view,fleet.view,dispatch.view,finance.view,settlements.view}', '{drivers.edit,drivers.create}');
select app.secure('pay_tiers',           '{settlements.view,drivers.view,finance.view}', '{settlements.manage}');
select app.secure('person_pay_overrides','{settlements.view,drivers.view}', '{settlements.edit}');
select app.secure('bank_accounts',       '{finance.view}', '{finance.edit}');
select app.secure('categories',          '{finance.view}', '{finance.edit}');
select app.secure('category_rules',      '{finance.view}', '{finance.edit}');
select app.secure('vendors',             '{finance.view}', '{finance.edit}');
select app.secure('profit_targets',      '{finance.view,dashboard.view}', '{finance.edit}');
select app.secure('month_locks',         '{finance.view}', '{finance.manage}');
select app.secure('import_batches',      '{imports.view}', '{imports.create}');
select app.secure('loads',               '{dispatch.view,finance.view,settlements.view}', '{dispatch.edit,dispatch.create,imports.create}');
select app.secure('fuel_tx',             '{fleet.view,finance.view}', '{imports.create,fleet.edit}');
select app.secure('fuel_statements',     '{finance.view,settlements.view}', '{imports.create,finance.edit}');
select app.secure('bank_tx',             '{finance.view}', '{imports.create,finance.edit}');
select app.secure('eld_miles',           '{fleet.view,finance.view}', '{imports.create,fleet.edit}');
select app.secure('gps_positions',       '{fleet.view,dispatch.view}', '{fleet.manage}');
select app.secure('settlements',         '{settlements.view}', '{settlements.edit,settlements.approve}');
select app.secure('settlement_lines',    '{settlements.view}', '{settlements.edit}');
select app.secure('person_ledger',       '{settlements.view}', '{settlements.edit}');
select app.secure('alerts',              '{alerts.view}', '{alerts.edit,alerts.create,alerts.approve}');
select app.secure('alert_notes',         '{alerts.view}', '{alerts.edit,alerts.approve}');

alter table audit_log enable row level security;
alter table audit_log force row level security;
create policy audit_read on audit_log for select using (org_id = (select app.org_id()) and app.can('settings.view', 'employees.manage'));

alter table orgs enable row level security;
alter table orgs force row level security;
create policy orgs_read on orgs for select using (id = (select app.org_id()));
create policy orgs_update on orgs for update using (id = (select app.org_id()) and app.can('settings.manage'));

alter table roles enable row level security;
alter table roles force row level security;
create policy roles_read on roles for select using (org_id = (select app.org_id()));
create policy roles_write on roles for all using (org_id = (select app.org_id()) and app.can('employees.manage'))
  with check (org_id = (select app.org_id()) and app.can('employees.manage'));
alter table roles alter column org_id set default app.org_id();

alter table permission_catalog enable row level security;
create policy catalog_read on permission_catalog for select using (true);

-- users: see yourself; employee managers see and edit everyone in the company
create policy users_self on users for select using (id = app.uid() or (org_id = (select app.org_id()) and app.can('employees.view', 'employees.manage')));
create policy users_write on users for all using (org_id = (select app.org_id()) and app.can('employees.edit', 'employees.manage'))
  with check (org_id = (select app.org_id()) and app.can('employees.edit', 'employees.manage'));
alter table users alter column org_id set default app.org_id();

grant select on orgs, roles, permission_catalog to abn_app;
grant update on orgs to abn_app;
grant insert, update, delete on roles to abn_app;

-- ───────────── functions that knew about the old roles ─────────────
create or replace function app.guard_settlement() returns trigger language plpgsql as $$
begin
  if old.status in ('approved','paid') and new.status not in ('paid','void') then
    raise exception 'Approved settlements cannot be edited; void and issue a corrected one';
  end if;
  if old.status = 'void' then raise exception 'Void settlements are final'; end if;
  if new.status = 'approved' and old.status <> 'approved' then
    if old.status <> 'reviewed' then raise exception 'Only reviewed settlements can be approved'; end if;
    if not app.can('settlements.approve') then raise exception 'Your role can''t approve settlements'; end if;
    new.approved_by := app.uid(); new.approved_at := now();
  end if;
  if not app.can('settlements.edit') and (new.gross_cents, new.pay_cents, new.deductions_cents, new.additions_cents, new.net_cents)
       is distinct from (old.gross_cents, old.pay_cents, old.deductions_cents, old.additions_cents, old.net_cents) then
    raise exception 'Your role can approve settlements but not change amounts';
  end if;
  return new;
end $$;

create or replace function app.guard_alert() returns trigger language plpgsql as $$
begin
  if new.status <> old.status then
    if not app.can('alerts.approve') then raise exception 'Your role can''t close alerts'; end if;
    if new.status <> 'open' then new.closed_by := app.uid(); new.closed_at := now();
    else new.closed_by := null; new.closed_at := null; end if;
  end if;
  return new;
end $$;

create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare b jsonb; a jsonb;
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'password_hash' end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'password_hash' end;
  if tg_op = 'UPDATE' and b = a then return new; end if;
  insert into audit_log (org_id, user_id, table_name, row_id, action, before, after)
  values (coalesce((a->>'org_id')::bigint, (b->>'org_id')::bigint, app.org_id()), app.uid(), tg_table_name,
          coalesce((a->>'id')::bigint, (b->>'id')::bigint), lower(tg_op), b, a);
  return coalesce(new, old);
end $$;
create trigger roles_audit after insert or update or delete on roles for each row execute function app.audit();
create trigger orgs_audit after insert or update or delete on orgs for each row execute function app.audit();
create trigger roles_touch before insert or update on roles for each row execute function app.touch();

-- Owner role can't lose its owner flag, and a company can't be left without an active owner
create or replace function app.guard_owner() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'roles' and old.is_owner and (new.is_owner is distinct from true) then
    raise exception 'The owner role always keeps full access';
  end if;
  if tg_table_name = 'users' and not exists (
       select 1 from users u join roles r on r.id = u.role_id
        where u.org_id = new.org_id and u.active and r.is_owner and u.id <> new.id)
     and not (new.active and exists (select 1 from roles r where r.id = new.role_id and r.is_owner))
     and exists (select 1 from roles r where r.id = old.role_id and r.is_owner) then
    raise exception 'The company needs at least one active owner';
  end if;
  return new;
end $$;
create trigger roles_guard_owner before update on roles for each row execute function app.guard_owner();
create trigger users_guard_owner before update on users for each row execute function app.guard_owner();

-- Sign-in lookups now return company and role
drop function app.find_login(text);
create function app.find_login(p_email text)
returns table (id bigint, name text, password_hash text, active boolean, org_active boolean)
language sql stable security definer set search_path = public as $$
  select u.id, u.name, u.password_hash, u.active, o.active from users u join orgs o on o.id = u.org_id where lower(u.email) = lower(p_email)
$$;
drop function app.session_user_info(bigint);
create function app.session_user_info(p_id bigint)
returns table (id bigint, name text, email text, active boolean, sessions_revoked_at timestamptz,
               org_id bigint, org_name text, org_active boolean, role_key text, role_name text, is_owner boolean, perms text[], person_id bigint)
language sql stable security definer set search_path = public as $$
  select u.id, u.name, u.email, u.active, u.sessions_revoked_at, o.id, o.name, o.active, r.key, r.name, r.is_owner,
         case when r.is_owner then array(select area || '.' || action from permission_catalog) else r.perms end, u.person_id
    from users u join orgs o on o.id = u.org_id join roles r on r.id = u.role_id
   where u.id = p_id
$$;

-- First run: create the company, its default roles/data, and the owner account
drop function app.bootstrap_admin(text, text, text);
create function app.bootstrap_admin(p_company text, p_name text, p_email text, p_hash text) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_org bigint; v_role bigint; new_id bigint;
begin
  if exists (select 1 from users) then raise exception 'Setup already done'; end if;
  select id into v_org from orgs order by id limit 1;
  update orgs set name = coalesce(nullif(trim(p_company), ''), name) where id = v_org;
  perform app.seed_org(v_org);
  select id into v_role from roles where org_id = v_org and is_owner limit 1;
  insert into users (org_id, role_id, name, email, password_hash) values (v_org, v_role, p_name, lower(p_email), p_hash)
  returning id into new_id;
  return new_id;
end $$;

-- GPS feed: rows belong to the truck's company
create or replace function app.ingest_gps(p_device text, p_ts timestamptz, p_lat numeric, p_lon numeric,
                                          p_speed numeric, p_heading numeric, p_odometer numeric, p_source text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare t record;
begin
  if p_lat not between -90 and 90 or p_lon not between -180 and 180 then return false; end if;
  select id, org_id into t from trucks where gps_device_id = p_device or eld_device_id = p_device limit 1;
  if t.id is null then return false; end if;   -- unknown devices are ignored
  insert into gps_positions (org_id, truck_id, device_id, ts, lat, lon, speed_mph, heading, odometer, source)
  values (t.org_id, t.id, p_device, p_ts, p_lat, p_lon, p_speed, p_heading, p_odometer, coalesce(p_source, 'other'))
  on conflict do nothing;
  return true;
end $$;

grant execute on all functions in schema app to abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;
