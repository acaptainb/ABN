-- Driver days off (home time, vacation, sick): the driver asks from the phone, the office approves or enters it directly.
-- Planning a load into approved or requested days shows a warning, in the assignment check and in the truck suggestions. It never blocks:
-- dispatch may have agreed something by phone.
set client_min_messages = warning;

create table driver_time_off (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  person_id  bigint not null references people,
  from_on    date not null,
  to_on      date not null,
  kind       text not null default 'home' check (kind in ('home','vacation','sick','other')),
  status     text not null default 'requested' check (status in ('requested','approved','declined','cancelled')),
  note       text check (length(note) <= 500),             -- from whoever entered it
  answer     text check (length(answer) <= 500),           -- from the office, shown to the driver
  decided_by bigint references users,
  decided_at timestamptz,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (to_on >= from_on and to_on - from_on <= 366),
  constraint driver_time_off_overlap exclude using gist (person_id with =, daterange(from_on, to_on, '[]') with &&) where (status in ('requested','approved'))
);
create index driver_time_off_dates on driver_time_off (org_id, to_on);
select app.secure('driver_time_off', '{dispatch.view,drivers.view}', '{dispatch.edit,drivers.edit}');
create policy driver_time_off_portal on driver_time_off for select using ((select app.can('portal.view')) and person_id = (select app.person_id()));
grant select, insert on driver_time_off to abn_app;
grant update (status, answer) on driver_time_off to abn_app;
grant select on driver_time_off to abn_ai;
create trigger driver_time_off_touch before insert or update on driver_time_off for each row execute function app.touch();
create trigger driver_time_off_audit after insert or update or delete on driver_time_off for each row execute function app.audit();
create trigger driver_time_off_same_org before insert or update on driver_time_off for each row execute function app.check_org_refs('person_id:people');
create trigger driver_time_off_live after insert or update on driver_time_off for each row execute function app.live_notify('loads');

create or replace function app.day_range(p_from date, p_to date) returns text language sql immutable as $$
  select to_char(p_from, 'Mon FMDD') || case when p_to > p_from then ' – ' || to_char(p_to, 'Mon FMDD') else '' end
$$;

create or replace function app.time_off_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if old.status in ('declined','cancelled') and new.status <> old.status then raise exception 'This request is closed. Enter the days again.'; end if;
    if new.status = 'requested' and old.status <> 'requested' then raise exception 'An answered request can''t go back to waiting'; end if;
  end if;
  if new.status in ('approved','declined') and (tg_op = 'INSERT' or new.status <> old.status) then new.decided_by := app.uid(); new.decided_at := now(); end if;
  return new;
end $$;
create trigger driver_time_off_rules before insert or update on driver_time_off for each row execute function app.time_off_rules();

create or replace function app.time_off_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text := (select full_name from people where id = new.person_id); days text := app.day_range(new.from_on, new.to_on); t record;
begin
  if tg_op = 'UPDATE' and new.status = old.status then return null; end if;
  if new.status = 'requested' then
    perform app.notify(new.org_id, '{dispatch.edit,drivers.edit}', 'time_off', who || ' asks for days off: ' || days, new.note, '/time-off', 'info', 'off:' || new.id);
  elsif new.status = 'cancelled' and app.uid() = (select u.id from users u where u.person_id = new.person_id and u.id = app.uid()) then
    perform app.notify(new.org_id, '{dispatch.edit,drivers.edit}', 'time_off', who || ' can work after all: ' || days, 'The driver cancelled the days off.', '/time-off', 'info', 'off:' || new.id);
  elsif new.status in ('approved','declined','cancelled') then                    -- the office answered: tell the driver
    for t in select u.id from users u where u.org_id = new.org_id and u.person_id = new.person_id and u.active and u.id <> app.uid() loop
      perform app.notify(new.org_id, '{}', 'time_off', 'Days off ' || days || ': ' || new.status, new.answer, '/portal', 'info', 'offa:' || new.id, t.id);
    end loop;
    insert into telegram_outbox (org_id, link_id, kind, title, body, data, dedupe_key)
    select new.org_id, l.id, 'time_off', 'Days off', new.answer, jsonb_build_object('status', new.status, 'from', new.from_on, 'to', new.to_on), 'off:' || new.id || ':' || new.status
      from telegram_links l where l.active and l.org_id = new.org_id and l.person_id = new.person_id on conflict do nothing;
  end if;
  return null;
end $$;
create trigger driver_time_off_notify after insert or update on driver_time_off for each row execute function app.time_off_notify();

-- The driver's side
create or replace function app.request_time_off(p_from date, p_to date, p_kind text, p_note text) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not app.can('portal.view') or app.person_id() is null then raise exception 'Only drivers can do this'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'The last day can''t be before the first day'; end if;
  if p_from < (now() at time zone app.org_tz())::date then raise exception 'These days are already over'; end if;
  if p_from > current_date + 366 then raise exception 'That is more than a year away'; end if;
  insert into driver_time_off (org_id, person_id, from_on, to_on, kind, note) values (app.org_id(), app.person_id(), p_from, p_to, coalesce(p_kind, 'home'), nullif(trim(p_note), '')) returning id into v_id;
  return v_id;
exception when exclusion_violation then raise exception 'You already asked for some of these days';
end $$;
create or replace function app.cancel_time_off(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not app.can('portal.view') or app.person_id() is null then raise exception 'Only drivers can do this'; end if;
  update driver_time_off set status = 'cancelled' where id = p_id and person_id = app.person_id() and status in ('requested','approved') and to_on >= (now() at time zone app.org_tz())::date;
  if not found then raise exception 'These days can''t be cancelled any more'; end if;
end $$;

-- Warnings while planning. The two functions are changed in place, so later fixes to them aren't lost.
do $$
declare src text := pg_get_functiondef('app.assignment_problems(bigint,bigint,bigint,date,date,bigint)'::regprocedure); s text;
begin
  s := replace(src, '        select (case when l.truck_id = p_truck then ''The truck''',
'        select c.full_name || case o.status when ''approved'' then '' is off '' else '' asked to be off '' end || app.day_range(o.from_on, o.to_on)
          from crew c join driver_time_off o on o.person_id = c.id and o.status in (''approved'',''requested''), d where o.from_on <= d.de and o.to_on >= d.pu
        union all
        select (case when l.truck_id = p_truck then ''The truck''');
  if s = src then raise exception 'assignment_problems() is not what this migration expects'; end if;
  execute s;
  src := pg_get_functiondef('app.suggest_trucks(bigint)'::regprocedure);
  s := replace(src, '             case when t.registration_expires >= l.pu_date',
'             (select string_agg(p.full_name || case o.status when ''approved'' then '' is off '' else '' asked to be off '' end || app.day_range(o.from_on, o.to_on), ''; '') from truck_assignments a join people p on p.id = a.person_id
               join driver_time_off o on o.person_id = p.id and o.status in (''approved'',''requested'') and o.from_on <= coalesce(l.del_date, l.pu_date) and o.to_on >= l.pu_date
               where a.truck_id = t.id and l.pu_date between a.start_date and coalesce(a.end_date, ''infinity'')),
             case when t.registration_expires >= l.pu_date');
  if s = src then raise exception 'suggest_trucks() is not what this migration expects'; end if;
  execute s;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.day_range(date, date), app.request_time_off(date, date, text, text), app.cancel_time_off(bigint) to abn_app;
