-- Safety log: accidents and roadside inspections, the deadlines that follow from them, and the DOT accident register.
--   accidents               what happened. dot_recordable and test_required are worked out from the facts, never typed
--   roadside_inspections    one row per report, inspection_violations its lines (no lines = a clean inspection, worth recording too)
--   safety_todo             what still has to be done, with the rule and the deadline
--   accident_register       49 CFR 390.15(b): recordable accidents of the last 3 years
--   safety_by_subject       per driver and truck, last 24 months
-- A record is never deleted: a mistake gets a void_reason and leaves every list. Aid for the safety person, not legal advice.
set client_min_messages = warning;

create or replace function app.org_tz(p_org bigint default app.org_id()) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select s.value #>> '{}' from settings s join pg_timezone_names z on z.name = s.value #>> '{}' where s.org_id = p_org and s.key = 'timezone'), 'America/Chicago')
$$;

create table accidents (
  id              bigint generated always as identity primary key,
  org_id          bigint not null references orgs default app.org_id(),
  occurred_at     timestamptz not null check (occurred_at <= now() + interval '1 hour'),
  place           text,                                    -- road, mile marker, facility
  city            text,
  state           text check (state ~ '^[A-Z]{2}$'),
  entity_id       bigint references entities,
  truck_id        bigint references trucks,
  person_id       bigint references people,                -- our driver
  load_id         bigint references loads,
  trailer         text,
  description     text not null check (length(trim(description)) > 0),
  fatalities      int not null default 0 check (fatalities >= 0),
  injuries        int not null default 0 check (injuries >= 0),
  medical_away    boolean not null default false,          -- someone was treated away from the scene right away
  tow_away        boolean not null default false,          -- a vehicle was disabled and towed
  hazmat_released boolean not null default false,          -- fuel from the vehicles' own tanks doesn't count
  driver_cited    boolean,                                 -- null = not known yet
  other_party     text,
  police_report   text,
  alcohol_test_at timestamptz,
  drug_test_at    timestamptz,
  test_note       text,                                    -- why a test was late or not done (382.303(d) wants this on file)
  preventable     text not null default 'undecided' check (preventable in ('undecided','yes','no')),
  claim_number    text,
  claim_status    text not null default 'none' check (claim_status in ('none','open','closed')),
  our_cost_cents  bigint not null default 0 check (our_cost_cents >= 0),       -- deductible and damage we paid ourselves
  notes           text,
  source          text not null default 'office' check (source in ('office','driver')),
  void_reason     text check (length(trim(void_reason)) >= 5),
  dot_recordable  boolean generated always as (fatalities > 0 or medical_away or tow_away) stored,                            -- 49 CFR 390.5
  test_required   boolean generated always as (fatalities > 0 or (driver_cited is true and (medical_away or tow_away))) stored,  -- 49 CFR 382.303
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (injuries > 0 or not medical_away),
  check (alcohol_test_at >= occurred_at), check (drug_test_at >= occurred_at)
);
create index accidents_when on accidents (org_id, occurred_at desc);
create index accidents_truck on accidents (truck_id);
create index accidents_person on accidents (person_id);

create table roadside_inspections (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  inspected_on  date not null check (inspected_on <= current_date + 1),
  report_number text,
  level         int check (level between 1 and 8),
  place         text,
  state         text not null check (state ~ '^[A-Z]{2}$'),
  entity_id     bigint references entities,
  truck_id      bigint references trucks,
  person_id     bigint references people,
  trailer       text,
  certified_on  date check (certified_on >= inspected_on),   -- repairs done and the report signed (396.9(d)(3))
  notes         text,
  void_reason   text check (length(trim(void_reason)) >= 5),
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (truck_id is not null or person_id is not null)
);
create unique index roadside_inspections_report on roadside_inspections (org_id, state, upper(report_number)) where report_number is not null and void_reason is null;
create index roadside_inspections_when on roadside_inspections (org_id, inspected_on desc);

create table inspection_violations (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  inspection_id bigint not null references roadside_inspections on delete cascade,
  code          text,                                       -- e.g. 393.47(e)
  description   text not null check (length(trim(description)) > 0),
  area          text not null default 'vehicle' check (area in ('driver','vehicle','hazmat')),
  out_of_service boolean not null default false,
  challenge     text not null default 'none' check (challenge in ('none','requested','removed','denied')),   -- DataQs request for review
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create index inspection_violations_inspection on inspection_violations (inspection_id);

alter table documents add column accident_id bigint references accidents, add column inspection_id bigint references roadside_inspections;
create index documents_accident on documents (accident_id) where accident_id is not null;
create index documents_inspection on documents (inspection_id) where inspection_id is not null;
create trigger documents_safety_same_org before insert or update on documents for each row execute function app.check_org_refs('accident_id:accidents', 'inspection_id:roadside_inspections');

select app.secure('accidents', '{drivers.view,fleet.view}', '{drivers.edit,fleet.edit}');
select app.secure('roadside_inspections', '{drivers.view,fleet.view}', '{drivers.edit,fleet.edit}');
select app.secure('inspection_violations', '{drivers.view,fleet.view}', '{drivers.edit,fleet.edit}');
-- dispatch usually hears first: they can write an accident down, the rest of the file is for safety and the owner
create policy accidents_dispatch_insert on accidents for insert with check (org_id = (select app.org_id()) and (select app.can('dispatch.edit')));
grant select, insert, update on accidents, roadside_inspections to abn_app;
grant select, insert, update, delete on inspection_violations to abn_app;
grant select on accidents, roadside_inspections, inspection_violations to abn_ai;
do $$
declare t text;
begin
  foreach t in array array['accidents','roadside_inspections','inspection_violations'] loop
    execute format('create trigger %I before insert or update on %I for each row execute function app.touch()', t || '_touch', t);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function app.audit()', t || '_audit', t);
  end loop;
end $$;
create trigger accidents_same_org before insert or update on accidents for each row execute function app.check_org_refs('entity_id:entities', 'truck_id:trucks', 'person_id:people', 'load_id:loads');
create trigger roadside_inspections_same_org before insert or update on roadside_inspections for each row execute function app.check_org_refs('entity_id:entities', 'truck_id:trucks', 'person_id:people');
create trigger inspection_violations_same_org before insert or update on inspection_violations for each row execute function app.check_org_refs('inspection_id:roadside_inspections');

-- The company on the record is the truck's (else the driver's), unless someone chose another
create or replace function app.safety_entity() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.entity_id := coalesce(new.entity_id, (select entity_id from trucks where id = new.truck_id), (select entity_id from people where id = new.person_id));
  return new;
end $$;
create trigger accidents_entity before insert or update on accidents for each row execute function app.safety_entity();
create trigger roadside_inspections_entity before insert or update on roadside_inspections for each row execute function app.safety_entity();

-- ───────────── views ─────────────
create view accident_register with (security_invoker = true) as
select a.id, a.entity_id, e.name company, e.usdot, (a.occurred_at at time zone app.org_tz(a.org_id))::date accident_date, a.city, a.state, p.full_name driver, t.unit_no truck,
       a.injuries, a.fatalities, a.hazmat_released
  from accidents a left join entities e on e.id = a.entity_id left join people p on p.id = a.person_id left join trucks t on t.id = a.truck_id
 where a.dot_recordable and a.void_reason is null and a.occurred_at >= now() - interval '3 years';

create view safety_todo with (security_invoker = true) as
with a as (
  select a.*, concat_ws(' · ', coalesce('Truck ' || t.unit_no, p.full_name), to_char(a.occurred_at at time zone app.org_tz(a.org_id), 'Mon FMDD')) label
    from accidents a left join trucks t on t.id = a.truck_id left join people p on p.id = a.person_id
   where a.void_reason is null and a.occurred_at >= now() - interval '3 years'
), items as (
  select org_id, entity_id, id accident_id, null::bigint inspection_id, label, x.item, x.what, x.rule, x.due_at
    from a cross join lateral (values
      ('ticket', 'Find out whether our driver got a ticket: it decides if the driver must be tested', '49 CFR 382.303', a.occurred_at + interval '8 hours',
        a.driver_cited is null and a.fatalities = 0 and (a.medical_away or a.tow_away)),
      ('alcohol', 'Alcohol test within 2 hours, no later than 8. If it was late or not done, write down why', '49 CFR 382.303(d)(1)', a.occurred_at + interval '8 hours',
        a.test_required and a.test_note is null and (a.alcohol_test_at is null or a.alcohol_test_at > a.occurred_at + interval '2 hours')),
      ('drug', 'Drug test within 32 hours. If it was not done, write down why', '49 CFR 382.303(d)(2)', a.occurred_at + interval '32 hours',
        a.test_required and a.test_note is null and (a.drug_test_at is null or a.drug_test_at > a.occurred_at + interval '32 hours')),
      ('facts', 'Accident register: fill in the driver, city and state', '49 CFR 390.15(b)(1)', a.occurred_at + interval '7 days',
        a.dot_recordable and (a.person_id is null or a.city is null or a.state is null)),
      ('report', 'Keep a copy of the police or insurance accident report', '49 CFR 390.15(b)(2)', a.occurred_at + interval '30 days',
        a.dot_recordable and not exists (select 1 from documents d where d.accident_id = a.id and not d.archived and d.doc_type = 'accident_report')),
      ('preventable', 'Decide whether our driver could have prevented it', 'Company practice', a.occurred_at + interval '30 days', a.preventable = 'undecided')
    ) x(item, what, rule, due_at, needed) where x.needed
  union all
  select i.org_id, i.entity_id, null, i.id, concat_ws(' · ', coalesce('Truck ' || t.unit_no, p.full_name), to_char(i.inspected_on, 'Mon FMDD')), 'certify',
         'Fix the violations, sign the inspection report and keep it 12 months', '49 CFR 396.9(d)(3)', ((i.inspected_on + 16)::timestamp - interval '1 minute') at time zone app.org_tz(i.org_id)
    from roadside_inspections i left join trucks t on t.id = i.truck_id left join people p on p.id = i.person_id
   where i.void_reason is null and i.certified_on is null and i.inspected_on >= current_date - 365
     and exists (select 1 from inspection_violations v where v.inspection_id = i.id and v.area <> 'driver')
)
select items.*, due_at < now() overdue from items;

create view safety_by_subject with (security_invoker = true) as
with ev as (
  select a.truck_id, a.person_id, 1 accidents, a.dot_recordable::int recordable, (a.preventable = 'yes')::int preventable, 0 inspections, 0 clean, 0 violations, 0 oos, (a.occurred_at at time zone app.org_tz(a.org_id))::date on_day
    from accidents a where a.void_reason is null and a.occurred_at >= now() - interval '24 months'
  union all
  select i.truck_id, i.person_id, 0, 0, 0, 1, (count(v.id) = 0)::int, count(v.id)::int, count(v.id) filter (where v.out_of_service)::int, i.inspected_on
    from roadside_inspections i left join inspection_violations v on v.inspection_id = i.id and v.challenge <> 'removed'
   where i.void_reason is null and i.inspected_on >= current_date - interval '24 months' group by i.id
)
select s.subject, s.subject_id, s.label, s.entity_id, sum(ev.accidents)::int accidents, sum(ev.recordable)::int recordable, sum(ev.preventable)::int preventable,
       sum(ev.inspections)::int inspections, sum(ev.clean)::int clean, sum(ev.violations)::int violations, sum(ev.oos)::int out_of_service, max(ev.on_day) last_on
  from ev join (select 'driver' subject, id subject_id, full_name label, entity_id from people
                union all select 'truck', id, unit_no, entity_id from trucks) s on s.subject_id = case s.subject when 'driver' then ev.person_id else ev.truck_id end
 group by 1, 2, 3, 4;
grant select on accident_register, safety_todo, safety_by_subject to abn_app, abn_ai;

-- ───────────── the driver reports it from the phone ─────────────
create or replace function app.report_accident(p_what text, p_hurt boolean, p_tow boolean, p_place text, p_lat numeric default null, p_lon numeric default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_person bigint := app.person_id(); l record; v_truck bigint; v_id bigint;
begin
  if not app.can('portal.view') or v_person is null then raise exception 'Only drivers can do this'; end if;
  if length(trim(coalesce(p_what, ''))) < 3 then raise exception 'Write in a few words what happened'; end if;
  -- two taps on a bad connection are one accident
  select id into v_id from accidents where org_id = app.org_id() and person_id = v_person and source = 'driver' and void_reason is null and created_at > now() - interval '30 minutes' order by id desc limit 1;
  if v_id is not null then
    update accidents set description = case when position(trim(p_what) in description) > 0 then description else description || E'\n' || left(trim(p_what), 2000) end,
           place = coalesce(place, nullif(trim(p_place), '')), tow_away = tow_away or coalesce(p_tow, false),
           injuries = greatest(injuries, coalesce(p_hurt, false)::int) where id = v_id;
    return v_id;
  end if;
  select ld.id, ld.truck_id into l from loads ld where ld.id in (select app.my_load_ids())
     and ld.dispatch_status in ('dispatched','in_transit','at_pickup','picked_up','at_delivery') order by ld.pu_date desc, ld.id desc limit 1;
  v_truck := coalesce(l.truck_id, (select a.truck_id from truck_assignments a where a.org_id = app.org_id() and a.person_id = v_person
     and current_date between a.start_date and coalesce(a.end_date, 'infinity') order by a.start_date desc limit 1));
  insert into accidents (org_id, occurred_at, place, truck_id, person_id, load_id, description, injuries, tow_away, source, notes)
  values (app.org_id(), now(), nullif(left(trim(p_place), 300), ''), v_truck, v_person, l.id, left(trim(p_what), 2000), coalesce(p_hurt, false)::int, coalesce(p_tow, false), 'driver',
          case when p_lat is not null and p_lon is not null then format('Phone location when reported: %s, %s', round(p_lat, 5), round(p_lon, 5)) end)
  returning id into v_id;
  return v_id;
end $$;

create or replace function app.accident_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if new.occurred_at < now() - interval '2 days' then return null; end if;                 -- history being entered, nobody has to run
  who := concat_ws(' · ', 'Truck ' || (select unit_no from trucks where id = new.truck_id), (select full_name from people where id = new.person_id));
  perform app.notify(new.org_id, '{drivers.edit,fleet.edit,dispatch.edit}', 'safety', 'Accident reported' || coalesce(' · ' || nullif(who, ''), ''),
    left(new.description, 200) || case when new.injuries > 0 then ' · Someone is hurt.' else '' end, '/safety/accidents/' || new.id, 'high', 'accident:' || new.id);
  return null;
end $$;
create trigger accidents_notify after insert on accidents for each row execute function app.accident_notify();

-- Deadlines (worker, every minute). One notification per item; the text doesn't change, so it isn't repeated.
create or replace function app.run_safety() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select * from safety_todo t where t.due_at > now() - interval '60 days'
              and (t.item in ('ticket','alcohol','drug') or t.due_at < now() + case t.item when 'certify' then interval '5 days' else interval '0' end) loop
    n := n + app.notify(r.org_id, '{drivers.edit,fleet.edit}', 'safety', r.what, r.label || ' · ' || r.rule,
      coalesce('/safety/accidents/' || r.accident_id, '/safety/inspections/' || r.inspection_id), case when r.item in ('ticket','alcohol','drug') then 'high' else 'warn' end,
      'safety:' || r.item || ':' || coalesce(r.accident_id, r.inspection_id));
  end loop;
  return n;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.org_tz(bigint) to abn_app, abn_ai;
grant execute on function app.report_accident(text, boolean, boolean, text, numeric, numeric), app.run_safety() to abn_app;
