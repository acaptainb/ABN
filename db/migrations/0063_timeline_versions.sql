-- 1. timeline: everything that happened with a truck, a driver or a load, in one list. It runs with the reader's own permissions, so each person
--    sees only the sources their role may see; no amounts of loads in it.
-- 2. document versions: a new paper replaces the old one. The old one is archived, not deleted.
set client_min_messages = warning;

-- The company's time zone. The first version (0048) looked the name up in the full list of time zones each time: milliseconds per row.
create or replace function app.org_tz(p_org bigint default app.org_id()) returns text
language plpgsql stable security definer set search_path = public as $$
declare v text := (select s.value #>> '{}' from settings s where s.org_id = p_org and s.key = 'timezone');
begin
  if v is null then return 'America/Chicago'; end if;
  perform now() at time zone v;
  return v;
exception when invalid_parameter_value then return 'America/Chicago';      -- not a time zone
end $$;

create view timeline with (security_invoker = true) as
select l.truck_id, l.person_id, l.id load_id, (l.pu_date::timestamp + interval '12 hours') at time zone app.org_tz(l.org_id) at, 'load'::text kind,
       'Load ' || coalesce(l.load_number, l.trip_id, '#' || l.id) title,
       concat_ws(' → ', nullif(concat_ws(', ', l.origin_city, l.origin_state), ''), nullif(concat_ws(', ', l.dest_city, l.dest_state), '')) || ' · ' || replace(l.dispatch_status, '_', ' ') detail,
       null::bigint amount_cents, '/dispatch/loads/' || l.id href
  from loads l where l.void_key = 0 and l.dispatch_status <> 'cancelled' and l.pu_date is not null and not exists (select 1 from loads c where c.corrects_id = l.id)
union all
select f.truck_id, null, null, f.ts, 'fuel', 'Fuel' || coalesce(' at ' || nullif(f.merchant, ''), ''), concat_ws(' · ', nullif(concat_ws(', ', f.city, f.state), ''), round(f.gallons, 1) || ' gal', f.product), f.amount_cents, '/fuel'
  from fuel_tx f where f.truck_id is not null
union all
select r.truck_id, null, null, (r.opened_on::timestamp + interval '12 hours') at time zone app.org_tz(r.org_id), 'repair', r.title, concat_ws(' · ', s.name, case when r.closed_on is null then 'still open' when r.closed_on > r.opened_on then (r.closed_on - r.opened_on) || ' days in the shop' end), nullif(r.cost_cents, 0), '/maintenance?truck=' || r.truck_id
  from service_records r left join shops s on s.id = r.shop_id
union all
select a.truck_id, a.person_id, a.load_id, a.occurred_at, 'accident', 'Accident' || case when a.dot_recordable then ' (DOT-recordable)' else '' end, left(a.description, 200), null, '/safety/accidents/' || a.id
  from accidents a where a.void_reason is null
union all
select i.truck_id, i.person_id, null, (i.inspected_on::timestamp + interval '12 hours') at time zone app.org_tz(i.org_id), 'inspection', 'Roadside inspection, ' || i.state,
       case when v.n = 0 then 'no violations' else v.n || case when v.n = 1 then ' violation' else ' violations' end || case when v.oos > 0 then ', out of service' else '' end end, null, '/safety/inspections/' || i.id
  from roadside_inspections i cross join lateral (select count(*)::int n, count(*) filter (where out_of_service)::int oos from inspection_violations x where x.inspection_id = i.id and x.challenge <> 'removed') v where i.void_reason is null
union all
select a.truck_id, a.person_id, null, a.created_at, 'alert', a.title, a.severity || ' · ' || a.status, a.amount_cents, '/alerts/' || a.id from alerts a
union all
select f.truck_id, f.person_id, f.load_id, f.happened_at, 'telegram', f.summary, '“' || left(f.quote, 200) || '”', f.amount_cents, '/telegram?show=kept' from telegram_facts f where f.status = 'approved'
union all
select d.truck_id, d.person_id, d.load_id, d.created_at, 'document', d.title, initcap(replace(d.doc_type, '_', ' ')), null, '/api/documents/' || d.id from documents d where not d.archived
union all
select null, o.person_id, null, (o.from_on::timestamp + interval '12 hours') at time zone app.org_tz(o.org_id), 'time_off', 'Days off', app.day_range(o.from_on, o.to_on), null, '/time-off' from driver_time_off o where o.status = 'approved';
grant select on timeline to abn_app, abn_ai;
grant execute on function app.day_range(date, date) to abn_ai;
create index if not exists loads_person_date on loads (person_id, pu_date desc) where person_id is not null;
create index if not exists alerts_truck on alerts (truck_id, created_at desc) where truck_id is not null;
create index if not exists alerts_person on alerts (person_id, created_at desc) where person_id is not null;
create index if not exists documents_truck on documents (truck_id, created_at desc) where truck_id is not null;
create index if not exists documents_person on documents (person_id, created_at desc) where person_id is not null;

create unique index documents_one_successor on documents (replaces_id) where replaces_id is not null;
-- A new version is the same kind of paper about the same thing. Then the old one leaves the lists.
create or replace function app.document_replaces() returns trigger
language plpgsql security definer set search_path = public as $$
declare o documents;
begin
  if new.replaces_id is null then return null; end if;
  select * into o from documents where id = new.replaces_id and org_id = new.org_id;
  if o.id is null or not app.can('documents.create', 'documents.edit') then raise exception 'The old paper wasn''t found'; end if;
  if o.archived then raise exception 'That paper was already replaced or archived. Reload the page.'; end if;
  if (o.category, o.doc_type) is distinct from (new.category, new.doc_type) or (o.truck_id, o.person_id, o.load_id, o.entity_id, o.customer_id) is distinct from (new.truck_id, new.person_id, new.load_id, new.entity_id, new.customer_id) then
    raise exception 'The new version must be the same kind of paper as the old one (%)', replace(o.doc_type, '_', ' ');
  end if;
  update documents set archived = true where id = o.id;
  return null;
end $$;
create trigger documents_replaces after insert on documents for each row execute function app.document_replaces();

revoke execute on all functions in schema app from public;
