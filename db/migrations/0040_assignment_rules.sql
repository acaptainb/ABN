-- A load can't go to a driver whose CDL or medical card, or a truck whose registration, insurance or annual inspection, has expired by the
-- pickup date. Only the owner can allow it, with a reason that stays on the load's timeline. A date nobody entered never blocks.
--   check first:  select app.assignment_check(truck_id, person_id, pickup_date, delivery_date, load_id|null) → {"blockers":[…],"warnings":[…]}
--   allow it:     select app.allow_assignment(load_id, truck_id, person_id, 'reason')   (owner only), then assign as usual
-- Enforced when a truck or driver is put on a load, whatever page does it. Imported history isn't checked.
create table assignment_overrides (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  load_id    bigint not null references loads on delete cascade,
  truck_id   bigint references trucks,
  person_id  bigint references people,
  reason     text not null check (length(trim(reason)) >= 5),
  blockers   text[] not null,
  created_at timestamptz not null default now(),
  created_by bigint not null references users default app.uid()
);
create index assignment_overrides_load on assignment_overrides (load_id);
select app.secure('assignment_overrides', '{dispatch.view}', '{}');
grant select on assignment_overrides to abn_app;
create trigger assignment_overrides_audit after insert on assignment_overrides for each row execute function app.audit();

-- internal: no permission check
create or replace function app.assignment_problems(p_org bigint, p_truck bigint, p_person bigint, p_pickup date, p_delivery date, p_load bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  with d as (select coalesce(p_pickup, current_date) pu, greatest(coalesce(p_delivery, p_pickup, current_date), coalesce(p_pickup, current_date)) de),
  crew as (select distinct p.id, p.full_name, p.license_expires, p.medical_card_expires from d, people p
            where p.org_id = p_org and (p.id = p_person or p.id in (select x.person_id from app.payees(p_truck, p_person, d.pu) x))),
  papers as (
    select c.full_name || ': ' || x.item as label, x.expires from crew c cross join lateral (values ('CDL', c.license_expires), ('medical card', c.medical_card_expires)) x(item, expires)
    union all
    select 'Truck ' || t.unit_no || ': ' || x.item, x.expires from trucks t
      cross join lateral (values ('registration', t.registration_expires), ('insurance', t.insurance_expires), ('annual inspection', t.inspection_expires)) x(item, expires)
     where t.id = p_truck and t.org_id = p_org)
  select jsonb_build_object(
    'blockers', coalesce((select jsonb_agg(label || case when expires < current_date then ' expired ' else ' expires ' end || to_char(expires, 'Mon DD, YYYY') order by label) from papers, d where expires < d.pu), '[]'),
    'warnings', coalesce((select jsonb_agg(w) from (
        select label || ' expires ' || to_char(expires, 'Mon DD') || ', before the delivery' w from papers, d where expires >= d.pu and expires < d.de
        union all
        select 'Truck ' || t.unit_no || ' is ' || replace(t.status, '_', ' ') from trucks t where t.id = p_truck and t.org_id = p_org and t.status in ('maintenance','out_of_service')
        union all
        select (case when l.truck_id = p_truck then 'The truck' else 'The driver' end) || ' is already on load ' || coalesce(l.load_number, l.trip_id, l.id::text) || ' (' || to_char(l.pu_date, 'Mon DD') || ' – ' || to_char(coalesce(l.del_date, l.pu_date), 'Mon DD') || ')'
          from loads l, d where l.org_id = p_org and l.void_key = 0 and l.id is distinct from p_load and (l.truck_id = p_truck or l.person_id = p_person)
           and l.dispatch_status in ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery')
           -- delivering in the morning and loading again the same day is normal
           and ((l.pu_date < d.de and coalesce(l.del_date, l.pu_date) > d.pu) or (l.pu_date = d.pu and coalesce(l.del_date, l.pu_date) = d.de))
      ) x), '[]'))
$$;

create or replace function app.assignment_check(p_truck bigint, p_person bigint, p_pickup date, p_delivery date, p_load bigint default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if app.org_id() is null or not app.can('dispatch.view') then raise exception 'Your role can''t see dispatch'; end if;
  return app.assignment_problems(app.org_id(), p_truck, p_person, p_pickup, p_delivery, p_load);
end $$;

create or replace function app.allow_assignment(p_load bigint, p_truck bigint, p_person bigint, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare l record; v_blockers text[];
begin
  if not exists (select 1 from users u join roles r on r.id = u.role_id where u.id = app.uid() and u.active and r.is_owner) then raise exception 'Only the owner can allow this'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'Write the reason: it stays on the load'; end if;
  select id, pu_date, del_date into l from loads where id = p_load and org_id = app.org_id();
  if l.id is null then raise exception 'Load not found'; end if;
  if not exists (select 1 from trucks where id = p_truck and org_id = app.org_id()) and p_truck is not null or not exists (select 1 from people where id = p_person and org_id = app.org_id()) and p_person is not null then
    raise exception 'Truck or driver not found'; end if;
  select array_agg(x) into v_blockers from jsonb_array_elements_text(app.assignment_problems(app.org_id(), p_truck, p_person, l.pu_date, l.del_date, l.id) -> 'blockers') x;
  if v_blockers is null then raise exception 'Nothing has expired here, you can assign it as usual'; end if;
  insert into assignment_overrides (org_id, load_id, truck_id, person_id, reason, blockers) values (app.org_id(), l.id, p_truck, p_person, trim(p_reason), v_blockers);
  insert into load_events (org_id, load_id, kind, body) values (app.org_id(), l.id, 'assign', 'Owner allowed the assignment although: ' || array_to_string(v_blockers, '; ') || '. Reason: ' || trim(p_reason));
end $$;

create or replace function app.check_assignment() returns trigger
language plpgsql security definer set search_path = public as $$
declare live constant text[] := '{assigned,dispatched,in_transit,at_pickup,picked_up,at_delivery}'; v jsonb; v_new boolean;
begin
  if not new.dispatch_status = any(live) or (new.truck_id is null and new.person_id is null) then return new; end if;
  if tg_op = 'INSERT' then
    if new.batch_id is not null then return new; end if;
    v_new := true;
  else
    v_new := new.truck_id is distinct from old.truck_id or new.person_id is distinct from old.person_id or not old.dispatch_status = any(live);
  end if;
  if not v_new or coalesce(new.del_date, new.pu_date) < current_date - 1 then return new; end if;       -- not when entering a trip that is already over
  v := app.assignment_problems(new.org_id, new.truck_id, new.person_id, new.pu_date, new.del_date, new.id) -> 'blockers';
  if jsonb_array_length(v) = 0 then return new; end if;
  -- an override covers the papers it was given for, on this load, with this truck and driver
  if exists (select 1 from assignment_overrides o where o.load_id = new.id and o.truck_id is not distinct from new.truck_id and o.person_id is not distinct from new.person_id
                and o.blockers @> array(select jsonb_array_elements_text(v))) then return new; end if;
  raise exception 'Can''t assign: %. Update the date if it was renewed, or the owner can allow it with a reason.', (select string_agg(x, '; ') from jsonb_array_elements_text(v) x);
end $$;
create trigger loads_compliance before insert or update of truck_id, person_id, dispatch_status on loads for each row execute function app.check_assignment();

-- Reminders start earlier: a CDL or insurance renewal takes weeks. 90 / 60 / 30 / 14 / 7 days, then expired.
do $$
declare src text := pg_get_functiondef('app.make_notifications()'::regprocedure); fixed text;
begin
  fixed := replace(replace(src, 'current_date + 30', 'current_date + 90'), 'then 14 else 30 end', 'then 14 when r.d <= current_date + 30 then 30 when r.d <= current_date + 60 then 60 else 90 end');
  if length(fixed) - length(src) < 50 then raise exception 'make_notifications() is not what this migration expects'; end if;
  execute fixed;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.assignment_check(bigint, bigint, date, date, bigint), app.allow_assignment(bigint, bigint, bigint, text) to abn_app;
