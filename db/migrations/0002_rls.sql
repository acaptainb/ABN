set client_min_messages = warning;
-- Row-level security. Roles are enforced here, not only in the UI.
-- The app connects as `abn_app` (never a superuser) and sets app.user_id per transaction.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'abn_app') then
    create role abn_app login password 'abn_app_local';   -- change outside local dev
  end if;
end $$;

grant usage on schema public, app to abn_app;
grant select on all tables in schema public to abn_app;
grant usage on all sequences in schema public to abn_app;
grant execute on all functions in schema app to abn_app;

-- Write grants (RLS narrows them further per role)
grant insert, update on users to abn_app;
grant insert, update, delete on entities, trucks, trailers, people, pay_tiers, person_pay_overrides,
  truck_assignments, fuel_cards, recurring_costs, bank_accounts, categories, category_rules, vendors,
  profit_targets, alert_rule_settings, settings, month_locks, fuel_statements, settlements,
  settlement_lines, person_ledger, alert_notes, gps_positions to abn_app;
grant insert, update on import_batches, loads, fuel_tx, bank_tx, eld_miles, alerts to abn_app;
grant delete on loads, fuel_tx, bank_tx, eld_miles to abn_app;  -- only via batch void, admin
-- audit_log: inserted by a security-definer trigger only
revoke insert, update, delete on audit_log from abn_app;

-- Helper to declare the common policy shapes
create or replace function app.policy(t text, read_roles text[], write_roles text[]) returns void
language plpgsql as $$
begin
  execute format('alter table %I enable row level security', t);
  execute format('alter table %I force row level security', t);
  execute format('drop policy if exists %I on %I', t || '_read', t);
  execute format('drop policy if exists %I on %I', t || '_write', t);
  execute format('create policy %I on %I for select using (app.has_role(variadic %L::text[]))',
                 t || '_read', t, read_roles);
  execute format('create policy %I on %I for all using (app.has_role(variadic %L::text[])) with check (app.has_role(variadic %L::text[]))',
                 t || '_write', t, write_roles, write_roles);
end $$;

-- Master data: everyone signed in may read, admin writes
select app.policy(t, '{admin,owner,bookkeeper,viewer}', '{admin}') from unnest(array[
  'entities','trucks','trailers','people','pay_tiers','person_pay_overrides','truck_assignments',
  'fuel_cards','recurring_costs','bank_accounts','categories','vendors','alert_rule_settings',
  'settings','month_locks']) t;

-- Category rules: bookkeeper can "save as rule" from the queue
select app.policy('category_rules', '{admin,owner,bookkeeper,viewer}', '{admin,bookkeeper}');

-- Imported data: admin and bookkeeper import and categorize
select app.policy(t, '{admin,owner,bookkeeper,viewer}', '{admin,bookkeeper}') from unnest(array[
  'import_batches','loads','fuel_tx','fuel_statements','bank_tx','eld_miles']) t;

-- GPS feed is written by the ingest endpoint (runs as admin service user)
select app.policy('gps_positions', '{admin,owner,bookkeeper}', '{admin}');

-- Profit targets: owner and admin
select app.policy('profit_targets', '{admin,owner,bookkeeper,viewer}', '{admin,owner}');

-- Settlements and ledger: bookkeeper and viewer can't see pay
select app.policy(t, '{admin,owner}', '{admin}') from unnest(array[
  'settlement_lines','person_ledger']) t;
select app.policy('settlements', '{admin,owner}', '{admin,owner}');  -- owner approves (trigger limits columns)

-- Alerts: admin/owner/bookkeeper see and annotate; closing is checked in a trigger
select app.policy('alerts', '{admin,owner,bookkeeper}', '{admin,owner,bookkeeper}');
select app.policy('alert_notes', '{admin,owner,bookkeeper}', '{admin,owner,bookkeeper}');

-- Audit log: admin and owner read
alter table audit_log enable row level security;
alter table audit_log force row level security;
create policy audit_log_read on audit_log for select using (app.has_role('admin','owner'));

-- Users: you see yourself; admin sees and manages everyone.
alter table users enable row level security;
alter table users force row level security;
create policy users_self on users for select using (id = app.uid() or app.has_role('admin'));
create policy users_admin on users for all using (app.has_role('admin')) with check (app.has_role('admin'));
-- Sign-in runs before a user id exists; it goes through this narrow function.
create or replace function app.find_login(p_email text)
returns table (id bigint, name text, role text, password_hash text, active boolean, sessions_revoked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select id, name, role, password_hash, active, sessions_revoked_at from users where lower(email) = lower(p_email)
$$;
create or replace function app.session_user_info(p_id bigint)
returns table (id bigint, name text, email text, role text, active boolean, sessions_revoked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select id, name, email, role, active, sessions_revoked_at from users where id = p_id
$$;
create or replace function app.mark_sign_in(p_id bigint) returns void
language sql security definer set search_path = public as $$
  update users set last_sign_in = now() where id = p_id
$$;
-- First-run: create the first admin only while the users table is empty.
create or replace function app.bootstrap_admin(p_name text, p_email text, p_hash text) returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if exists (select 1 from users) then raise exception 'Setup already done'; end if;
  insert into users (name, email, password_hash, role) values (p_name, lower(p_email), p_hash, 'admin')
  returning id into new_id;
  return new_id;
end $$;
create or replace function app.needs_setup() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from users)
$$;
grant execute on all functions in schema app to abn_app;
