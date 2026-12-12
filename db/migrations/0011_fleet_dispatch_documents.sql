-- Phase 1: truck + driver profiles, customers, dispatch (loads, stops, status history), documents.
set client_min_messages = warning;

-- ───────────── trucks: status + compliance dates ─────────────
alter table trucks
  add column status text not null default 'available'
    check (status in ('available','maintenance','out_of_service','inactive')),   -- "on a load" is derived from dispatch
  add column registration_expires date,
  add column insurance_expires date,
  add column inspection_expires date,
  add column insurance_policy text,
  add column odometer numeric(10,1),
  add column odometer_at date;

-- ───────────── people: driver/employee profile ─────────────
alter table people
  add column status text not null default 'active' check (status in ('active','on_leave','inactive')),
  add column license_number text,
  add column license_state text,
  add column license_class text,
  add column license_expires date,
  add column medical_card_expires date,
  add column address text,
  add column emergency_contact text,
  add column employment_type text check (employment_type in ('company_driver','owner_operator','employee','contractor'));
alter table users add column position text;

-- ───────────── customers / brokers ─────────────
create table customers (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  name          text not null,
  kind          text not null default 'broker' check (kind in ('broker','shipper','amazon','other')),
  mc            text, contact_name text, email text, phone text, address text,
  payment_terms_days int not null default 30,
  active        boolean not null default true,
  notes         text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, name)
);

-- ───────────── loads: dispatch fields ─────────────
alter table loads drop constraint loads_source_check;
alter table loads add constraint loads_source_check check (source in ('relay','abn_manual','broker','dispatch','email'));
alter table loads
  add column load_number text,
  add column customer_id bigint references customers,
  add column dispatch_status text not null default 'completed'
    check (dispatch_status in ('new','available','assigned','dispatched','in_transit','at_pickup','picked_up',
                               'at_delivery','delivered','completed','cancelled','on_hold')),
  add column equipment text,
  add column weight_lbs numeric,
  add column commodity text,
  add column instructions text,
  add column reference_numbers text,
  add column dispatcher_id bigint references users,
  add column delivered_at timestamptz,
  add column completed_at timestamptz,
  add column updated_note text;
alter table loads alter column trip_id drop not null;
create index loads_dispatch_status on loads (org_id, dispatch_status) where dispatch_status not in ('completed','cancelled');

-- Imported rows stay immutable; loads entered in ABN (dispatch, email) can be edited (with history).
create or replace function app.guard_raw() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'loads' and old.batch_id is not null then
    if (new.trip_id, new.load_id, new.revenue_cents, new.pu_date, new.del_date, new.raw)
       is distinct from (old.trip_id, old.load_id, old.revenue_cents, old.pu_date, old.del_date, old.raw) then
      raise exception 'Imported load data is immutable; add a correction row instead';
    end if;
  end if;
  return new;
end $$;

create table load_stops (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  load_id    bigint not null references loads on delete cascade,
  seq        int not null,
  kind       text not null check (kind in ('pickup','delivery','stop')),
  facility   text,
  address    text,
  city       text, state text, zip text,
  lat        numeric(9,6), lon numeric(9,6),
  appt_start timestamptz, appt_end timestamptz,
  arrived_at timestamptz, departed_at timestamptz,
  arrival_source text check (arrival_source in ('gps','driver','dispatch','telegram')),
  notes      text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (load_id, seq)
);
create index load_stops_appt on load_stops (org_id, appt_start);

-- Every status change and note on a load (who, when, from where)
create table load_events (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  load_id    bigint not null references loads on delete cascade,
  ts         timestamptz not null default now(),
  kind       text not null check (kind in ('status','note','assign','stop','document','system')),
  from_status text, to_status text,
  body       text,
  source     text not null default 'dispatch' check (source in ('dispatch','driver','gps','telegram','email','system')),
  user_id    bigint references users default app.uid()
);
create index load_events_load on load_events (load_id, ts desc);

-- ───────────── documents ─────────────
create table documents (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  category    text not null check (category in ('company','driver','truck','load','financial')),
  doc_type    text not null,              -- registration, insurance, bol, pod, rate_con, license, medical_card, receipt, invoice, contract, other…
  title       text not null,
  file_name   text not null,
  mime        text not null,
  size_bytes  bigint not null,
  sha256      text not null,
  stored_path text not null,              -- on the home server, outside git
  truck_id    bigint references trucks,
  person_id   bigint references people,
  load_id     bigint references loads,
  entity_id   bigint references entities,
  customer_id bigint references customers,
  issued_on   date,
  expires_on  date,
  notes       text,
  replaces_id bigint references documents,   -- new version of an older document
  archived    boolean not null default false,
  source      text not null default 'upload' check (source in ('upload','email','telegram','driver','system')),
  text_content text,                           -- extracted text for search (filled by the document reader later)
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create index documents_links on documents (org_id, truck_id, person_id, load_id);
create index documents_expiry on documents (org_id, expires_on) where expires_on is not null and not archived;

-- ───────────── security ─────────────
select app.secure('customers',  '{dispatch.view,finance.view}', '{dispatch.edit,dispatch.create,finance.edit}');
select app.secure('load_stops', '{dispatch.view,finance.view,settlements.view}', '{dispatch.edit,dispatch.create}');
select app.secure('load_events','{dispatch.view,finance.view}', '{dispatch.edit,dispatch.create,dispatch.view}');
select app.secure('documents',  '{documents.view}', '{documents.create,documents.edit}');
grant select, insert, update, delete on customers, load_stops, documents to abn_app;
grant select, insert on load_events to abn_app;

do $$
declare t text;
begin
  foreach t in array array['customers','load_stops','documents'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function app.touch()', t, t);
    execute format('create trigger %I_audit after insert or update or delete on %I for each row execute function app.audit()', t, t);
  end loop;
end $$;
create trigger customers_same_org before insert or update on customers for each row execute function app.check_org_refs();
create trigger load_stops_same_org before insert or update on load_stops for each row execute function app.check_org_refs('load_id:loads');
create trigger load_events_same_org before insert or update on load_events for each row execute function app.check_org_refs('load_id:loads');
create trigger documents_same_org before insert or update on documents
  for each row execute function app.check_org_refs('truck_id:trucks','person_id:people','load_id:loads','entity_id:entities','customer_id:customers');
drop trigger if exists loads_same_org on loads;
create trigger loads_same_org before insert or update on loads
  for each row execute function app.check_org_refs('batch_id:import_batches','entity_id:entities','truck_id:trucks','person_id:people','customer_id:customers');

-- Status changes on loads are recorded automatically
create or replace function app.log_load_status() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.dispatch_status is distinct from old.dispatch_status then
    insert into load_events (org_id, load_id, kind, from_status, to_status, body, source)
    values (new.org_id, new.id, 'status', old.dispatch_status, new.dispatch_status, new.updated_note,
            coalesce(current_setting('app.event_source', true), 'dispatch'));
    if new.dispatch_status = 'delivered' and new.delivered_at is null then new.delivered_at := now(); end if;
    if new.dispatch_status = 'completed' and new.completed_at is null then new.completed_at := now(); end if;
  end if;
  if tg_op = 'UPDATE' and (new.truck_id, new.person_id) is distinct from (old.truck_id, old.person_id) then
    insert into load_events (org_id, load_id, kind, body, source)
    values (new.org_id, new.id, 'assign', 'Assignment changed', coalesce(current_setting('app.event_source', true), 'dispatch'));
  end if;
  new.updated_note := null;
  return new;
end $$;
create trigger loads_status_log before update on loads for each row execute function app.log_load_status();

-- ───────────── derived views ─────────────
-- Truck status shown everywhere: "on a load" when a dispatched load is active
create or replace view truck_status_now with (security_invoker = true) as
select t.id truck_id, t.unit_no, t.entity_id, t.ownership, t.status manual_status,
       case when t.status <> 'available' then t.status
            when l.id is not null then 'on_load' else 'available' end as status,
       l.id active_load_id, l.load_number, l.dispatch_status,
       (select string_agg(p.full_name, ' & ' order by a.seat) from truck_assignments a join people p on p.id = a.person_id
         where a.truck_id = t.id and current_date between a.start_date and coalesce(a.end_date, 'infinity')) drivers
  from trucks t
  left join lateral (
    select id, load_number, dispatch_status from loads
     where truck_id = t.id and dispatch_status in ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery')
     order by pu_date desc limit 1) l on true
 where t.active;

-- Everything that expires: trucks, drivers, documents (dashboard + reminders)
create or replace view expirations with (security_invoker = true) as
select 'truck'::text kind, t.id ref_id, t.unit_no label, 'Registration' item, t.registration_expires expires_on from trucks t where t.active and t.registration_expires is not null
union all select 'truck', t.id, t.unit_no, 'Insurance', t.insurance_expires from trucks t where t.active and t.insurance_expires is not null
union all select 'truck', t.id, t.unit_no, 'Annual inspection', t.inspection_expires from trucks t where t.active and t.inspection_expires is not null
union all select 'person', p.id, p.full_name, 'Driver license', p.license_expires from people p where p.active and p.license_expires is not null
union all select 'person', p.id, p.full_name, 'Medical card', p.medical_card_expires from people p where p.active and p.medical_card_expires is not null
union all select 'document', d.id, d.title, initcap(replace(d.doc_type, '_', ' ')), d.expires_on from documents d where not d.archived and d.expires_on is not null;

grant select on truck_status_now, expirations to abn_app;
grant execute on all functions in schema app to abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;
