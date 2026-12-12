-- Phase 4: live operations.
--   1. Live change signals (database → server-sent events → screens update without reloading)
--   2. Facilities (known shipper/receiver locations) + stop results (on time / late)
--   3. Notifications (per user, deduplicated)
--   4. On-time engine (GPS geofence arrivals/departures, ETA, late risk, detention, silent GPS)
--   5. Maintenance plans, service records, shops
set client_min_messages = warning;

-- ───────────── 1. live change signals ─────────────
-- Payload has no record ids or data: only company, topic and (for notifications) the user.
-- Screens re-read through normal permission-checked queries. Identical payloads in one
-- transaction are merged by Postgres, so a 5,000-row import sends one signal.
create or replace function app.live_notify() returns trigger language plpgsql as $$
declare r jsonb;
begin
  r := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  perform pg_notify('abn_live', json_build_object('o', (r->>'org_id')::bigint, 't', tg_argv[0],
                                                  'u', case when tg_argv[0] = 'notifications' then (r->>'user_id')::bigint end)::text);
  return null;
end $$;

-- ───────────── helpers ─────────────
create or replace function app.miles(lat1 numeric, lon1 numeric, lat2 numeric, lon2 numeric) returns numeric
language sql immutable parallel safe as $$
  select (2 * 3958.8 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2)
          + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2))))::numeric
$$;

create or replace function app.setting_num(p_org bigint, p_key text, p_default numeric) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select (value #>> '{}')::numeric from settings where org_id = p_org and key = p_key), p_default)
$$;

-- ───────────── 2. facilities + stop results ─────────────
create table facilities (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  name       text not null,
  address    text,
  city       text not null, state text not null, zip text,
  lat        numeric(9,6), lon numeric(9,6),
  radius_mi  numeric(4,2) not null default 0.5 check (radius_mi between 0.05 and 5),
  located_by text check (located_by in ('pin','geocoder','learned','import')),
  confirmed  boolean not null default false,       -- a person checked the pin
  notes      text,                                 -- dock hours, check-in rules
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create unique index facilities_key on facilities (org_id, lower(name), lower(city), state);

alter table load_stops
  add column facility_id bigint references facilities,
  add column eta        timestamptz,             -- estimate from the latest GPS position
  add column eta_at     timestamptz,
  add column risk       text check (risk in ('ok','at_risk','late')),
  add column result     text check (result in ('early','on_time','late')),
  add column late_min   int,
  add column geocode    text check (geocode in ('pending','found','not_found'));
create index load_stops_open on load_stops (load_id, seq) where departed_at is null;
create index load_stops_geocode on load_stops (org_id) where geocode = 'pending';

-- A stop picks up its location from a known facility; arrival sets on-time / late;
-- a stop arrived by hand learns its location from the truck's GPS at that moment.
create or replace function app.stop_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare f record; p record; deadline timestamptz;
begin
  if new.lat is null and new.city is not null then
    select id, lat, lon into f from facilities
     where org_id = new.org_id and lat is not null and state = new.state and lower(city) = lower(new.city)
       and lower(name) = lower(coalesce(new.facility, '')) limit 1;
    if f.id is not null then
      new.lat := f.lat; new.lon := f.lon; new.facility_id := f.id; new.geocode := 'found';
    elsif new.geocode is null then
      new.geocode := 'pending';
    end if;
  end if;
  if new.arrived_at is not null and (tg_op = 'INSERT' or (old.arrived_at, old.appt_start, old.appt_end) is distinct from (new.arrived_at, new.appt_start, new.appt_end)) then
    deadline := coalesce(new.appt_end, new.appt_start + interval '15 minutes');
    if deadline is null then
      new.result := null; new.late_min := null;
    elsif new.arrived_at > deadline then
      new.result := 'late'; new.late_min := ceil(extract(epoch from new.arrived_at - deadline) / 60);
    elsif new.appt_start is not null and new.arrived_at < new.appt_start - interval '2 hours' then
      new.result := 'early'; new.late_min := 0;
    else
      new.result := 'on_time'; new.late_min := 0;
    end if;
    new.risk := null; new.eta := null;
    -- learn the location from GPS when a person marked the arrival
    if new.lat is null and coalesce(new.arrival_source, '') <> 'gps' then
      select g.lat, g.lon into p from gps_positions g join loads l on l.truck_id = g.truck_id
       where l.id = new.load_id and g.ts between new.arrived_at - interval '20 minutes' and new.arrived_at + interval '20 minutes'
         and coalesce(g.speed_mph, 0) < 5
       order by abs(extract(epoch from g.ts - new.arrived_at)) limit 1;
      if p.lat is not null then
        new.lat := p.lat; new.lon := p.lon; new.geocode := 'found';
        if new.facility is not null and new.city is not null and new.state is not null then
          perform set_config('app.skip_facility_sync', '1', true);
          insert into facilities (org_id, name, city, state, zip, address, lat, lon, located_by)
          values (new.org_id, new.facility, new.city, new.state, new.zip, new.address, p.lat, p.lon, 'learned')
          on conflict (org_id, lower(name), lower(city), state) do update set lat = coalesce(facilities.lat, excluded.lat), lon = coalesce(facilities.lon, excluded.lon)
          returning id into new.facility_id;
          perform set_config('app.skip_facility_sync', '', true);
        end if;
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger load_stops_before before insert or update on load_stops for each row execute function app.stop_before();

-- Confirming / moving a facility pin updates open stops at that place
create or replace function app.facility_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lat is not null and coalesce(current_setting('app.skip_facility_sync', true), '') = '' then
    update load_stops s set lat = new.lat, lon = new.lon, facility_id = new.id, geocode = 'found'
     where s.org_id = new.org_id and s.departed_at is null and s.state = new.state and lower(s.city) = lower(new.city)
       and lower(coalesce(s.facility, '')) = lower(new.name)
       and (s.lat is null or s.facility_id = new.id);
  end if;
  return null;
end $$;
create trigger facilities_after after insert or update of lat, lon on facilities for each row execute function app.facility_after();

-- ───────────── 3. notifications ─────────────
create table notifications (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs,
  user_id    bigint not null references users,
  kind       text not null,
  title      text not null,
  body       text,
  link       text,
  severity   text not null default 'info' check (severity in ('info','warn','high')),
  dedupe_key text,
  created_at timestamptz not null default now(),
  read_at    timestamptz,
  unique (user_id, dedupe_key)
);
create index notifications_user on notifications (user_id, created_at desc);
create index notifications_unread on notifications (user_id) where read_at is null;

create table notification_prefs (
  org_id  bigint not null references orgs default app.org_id(),
  user_id bigint not null references users default app.uid(),
  kind    text not null,
  in_app  boolean not null default true,
  primary key (user_id, kind)
);

-- Each person sees and manages only their own notifications.
alter table notifications enable row level security;
alter table notifications force row level security;
create policy notifications_read on notifications for select using (user_id = (select app.uid()) and org_id = (select app.org_id()));
create policy notifications_update on notifications for update using (user_id = (select app.uid())) with check (user_id = (select app.uid()));
create policy notifications_delete on notifications for delete using (user_id = (select app.uid()));
alter table notification_prefs enable row level security;
alter table notification_prefs force row level security;
create policy notification_prefs_own on notification_prefs for all using (user_id = (select app.uid())) with check (user_id = (select app.uid()) and org_id = (select app.org_id()));
grant select, update (read_at), delete on notifications to abn_app;
grant select, insert, update, delete on notification_prefs to abn_app;

-- Send one notification to every active user in the company holding one of the permissions
-- (or exactly one user), unless they turned that kind off. Same key = same notification:
-- it is updated in place, and shown as unread again only when its text changed.
create or replace function app.notify(p_org bigint, p_perms text[], p_kind text, p_title text, p_body text,
                                      p_link text, p_sev text, p_key text, p_user bigint default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into notifications (org_id, user_id, kind, title, body, link, severity, dedupe_key)
  select p_org, u.id, p_kind, p_title, p_body, p_link, p_sev, p_key
    from users u join roles r on r.id = u.role_id
   where u.org_id = p_org and u.active
     and (case when p_user is not null then u.id = p_user else (r.is_owner or r.perms && p_perms) end)
     and not exists (select 1 from notification_prefs np where np.user_id = u.id and np.kind = p_kind and not np.in_app)
  on conflict (user_id, dedupe_key) do update
     set title = excluded.title, body = excluded.body, severity = excluded.severity, link = excluded.link,
         read_at = case when notifications.title is distinct from excluded.title or notifications.body is distinct from excluded.body
                        then null else notifications.read_at end,
         created_at = case when notifications.title is distinct from excluded.title then now() else notifications.created_at end
   where (notifications.title, notifications.body, notifications.severity, notifications.link)
         is distinct from (excluded.title, excluded.body, excluded.severity, excluded.link);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from public;

-- ───────────── 5. maintenance (tables first: the engine below updates odometers) ─────────────
create table shops (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  name       text not null,
  phone      text, address text, city text, state text, notes text,
  active     boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, name)
);

create table maintenance_plans (
  id              bigint generated always as identity primary key,
  org_id          bigint not null references orgs default app.org_id(),
  truck_id        bigint not null references trucks,
  kind            text not null check (kind in ('oil','pm_a','pm_b','tires','brakes','dot_inspection','reefer','dpf','alignment','other')),
  title           text not null,
  every_miles     int check (every_miles > 0),
  every_days      int check (every_days > 0),
  last_done_on    date,
  last_done_miles numeric(10,1),
  active          boolean not null default true,
  notes           text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (every_miles is not null or every_days is not null)
);
create index maintenance_plans_truck on maintenance_plans (truck_id) where active;

create table service_records (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  truck_id    bigint not null references trucks,
  plan_id     bigint references maintenance_plans,
  kind        text not null default 'repair' check (kind in ('oil','pm_a','pm_b','tires','brakes','dot_inspection','reefer','dpf','alignment','repair','breakdown','other')),
  title       text not null,
  opened_on   date not null default current_date,
  closed_on   date,
  odometer    numeric(10,1),
  shop_id     bigint references shops,
  cost_cents  bigint not null default 0 check (cost_cents >= 0),
  document_id bigint references documents,
  out_of_service boolean not null default true,   -- truck can't be dispatched while this is open
  notes       text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (closed_on is null or closed_on >= opened_on)
);
create index service_records_truck on service_records (truck_id, opened_on desc);
create index service_records_open on service_records (truck_id) where closed_on is null;

-- Open service → truck "in maintenance"; closed → plan reset + truck available again (when nothing else is open)
create or replace function app.service_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare t bigint := coalesce(new.truck_id, old.truck_id);
begin
  if tg_op <> 'DELETE' and new.closed_on is not null and new.plan_id is not null then
    update maintenance_plans set last_done_on = new.closed_on, last_done_miles = coalesce(new.odometer, last_done_miles)
     where id = new.plan_id and (last_done_on is null or last_done_on <= new.closed_on);
  end if;
  if exists (select 1 from service_records where truck_id = t and closed_on is null and out_of_service) then
    update trucks set status = 'maintenance' where id = t and status = 'available';
  else
    update trucks set status = 'available' where id = t and status = 'maintenance';
  end if;
  if tg_op <> 'DELETE' and new.odometer is not null then
    update trucks set odometer = new.odometer, odometer_at = coalesce(new.closed_on, new.opened_on)
     where id = t and (odometer is null or odometer < new.odometer);
  end if;
  return null;
end $$;
create trigger service_records_after after insert or update or delete on service_records for each row execute function app.service_after();

create or replace view maintenance_due with (security_invoker = true) as
select p.id plan_id, p.truck_id, t.unit_no, t.entity_id, p.kind, p.title, p.every_miles, p.every_days,
       p.last_done_on, p.last_done_miles, t.odometer,
       p.last_done_miles + p.every_miles next_due_miles,
       (p.last_done_miles + p.every_miles) - t.odometer miles_left,
       p.last_done_on + p.every_days next_due_on,
       (p.last_done_on + p.every_days) - current_date days_left,
       case
         when (p.every_miles is not null and t.odometer is not null and p.last_done_miles is not null and t.odometer > p.last_done_miles + p.every_miles)
           or (p.every_days is not null and p.last_done_on is not null and current_date > p.last_done_on + p.every_days) then 'overdue'
         when (p.every_miles is not null and t.odometer is not null and p.last_done_miles is not null and t.odometer > p.last_done_miles + p.every_miles * 0.9)
           or (p.every_days is not null and p.last_done_on is not null and current_date > p.last_done_on + p.every_days - 14) then 'due_soon'
         when p.last_done_on is null and p.last_done_miles is null then 'unknown'
         else 'ok' end status
  from maintenance_plans p join trucks t on t.id = p.truck_id
 where p.active and t.active;

-- ───────────── 4. on-time engine ─────────────
-- Deterministic rules, no AI. Called by the worker every 30 seconds.
--   arrival  : latest position inside the stop's geofence and inside for ≥ dwell minutes
--   departure: truck more than 1.5 × radius away after arriving
--   ETA      : straight-line miles × 1.2 at 55 mph + 30-min break per 8 h driving + 10-h rest per 11 h
--   risk     : ETA past the appointment → late; within 60 min of it → at risk
create or replace function app.run_ontime() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  l record; s record; p record;
  radius numeric; d numeric; drive numeric; v_eta timestamptz; deadline timestamptz; v_risk text;
  inside_since timestamptz; last_inside timestamptz; last_outside timestamptz;
  n_arr int := 0; n_dep int := 0; n_eta int := 0; n_odo int;
  label text;
begin
  perform set_config('app.event_source', 'gps', true);

  -- odometer from GPS / ELD (only ever goes up)
  update trucks t set odometer = round(x.odometer, 1), odometer_at = x.ts::date
    from (select distinct on (truck_id) truck_id, odometer, ts from gps_positions
           where odometer is not null and ts > now() - interval '2 days' order by truck_id, ts desc) x
   where t.id = x.truck_id and (t.odometer is null or t.odometer < x.odometer);
  get diagnostics n_odo = row_count;

  for l in
    select ld.id, ld.org_id, ld.truck_id, coalesce(ld.load_number, ld.trip_id) ref, ld.dispatch_status, t.unit_no
      from loads ld join trucks t on t.id = ld.truck_id
     where ld.dispatch_status in ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery')
  loop
    select * into p from gps_positions where truck_id = l.truck_id order by ts desc limit 1;
    continue when p.id is null;
    label := 'Truck ' || l.unit_no;

    -- GPS went quiet while on a load
    if p.ts < now() - make_interval(mins => app.setting_num(l.org_id, 'gps_silent_minutes', 30)::int)
       and p.ts > now() - interval '24 hours' and l.dispatch_status <> 'assigned' then
      perform app.notify(l.org_id, '{dispatch.view}', 'gps_silent', label || ': no GPS signal',
        'Last position ' || to_char(p.ts at time zone 'America/Chicago', 'Mon DD HH12:MI AM') || ' CT while on load ' || l.ref,
        '/dispatch/loads/' || l.id, 'warn', 'silent:' || l.truck_id || ':' || date_trunc('hour', p.ts));
    end if;

    select s0.*, coalesce(f.radius_mi, app.setting_num(l.org_id, 'geofence_miles', 0.5)) rad
      into s from load_stops s0 left join facilities f on f.id = s0.facility_id
     where s0.load_id = l.id and s0.departed_at is null order by s0.seq limit 1;
    continue when s.id is null or s.lat is null;
    radius := s.rad;
    d := app.miles(p.lat, p.lon, s.lat, s.lon);

    if s.arrived_at is null then
      if d <= radius then
        -- how long has the truck been inside without leaving?
        select max(ts) into last_outside from gps_positions g
         where g.truck_id = l.truck_id and g.ts > now() - interval '12 hours' and g.ts <= p.ts
           and app.miles(g.lat, g.lon, s.lat, s.lon) > radius;
        select min(ts) into inside_since from gps_positions g
         where g.truck_id = l.truck_id and g.ts > coalesce(last_outside, now() - interval '12 hours') and g.ts <= p.ts;
        if p.ts - inside_since >= make_interval(mins => app.setting_num(l.org_id, 'dwell_minutes', 3)::int) then
          update load_stops set arrived_at = inside_since, arrival_source = 'gps' where id = s.id;
          insert into load_events (org_id, load_id, kind, body, source, user_id)
          values (l.org_id, l.id, 'stop', format('Arrived at %s #%s (%s, %s) — by GPS', s.kind, s.seq, s.city, s.state), 'gps', null);
          update loads set dispatch_status = case s.kind when 'pickup' then 'at_pickup' when 'delivery' then 'at_delivery' else dispatch_status end
           where id = l.id and s.kind in ('pickup','delivery');
          select result, late_min into s.result, s.late_min from load_stops where id = s.id;
          perform app.notify(l.org_id, '{dispatch.view}', 'stop_update',
            format('%s arrived at %s in %s, %s', label, s.kind, s.city, s.state),
            'Load ' || l.ref || case s.result when 'late' then ' · ' || s.late_min || ' min late' when 'on_time' then ' · on time' when 'early' then ' · early' else '' end,
            '/dispatch/loads/' || l.id, case when s.result = 'late' then 'warn' else 'info' end, 'arr:' || s.id);
          n_arr := n_arr + 1;
        end if;
      else
        drive := d * 1.2 / 55.0;
        v_eta := greatest(now(), p.ts) + make_interval(secs => ((drive + floor(drive / 8) * 0.5 + floor(drive / 11) * 10) * 3600)::int);
        deadline := coalesce(s.appt_end, s.appt_start + interval '15 minutes');
        v_risk := case when deadline is null then 'ok' when v_eta > deadline then 'late'
                       when v_eta > deadline - interval '60 minutes' then 'at_risk' else 'ok' end;
        update load_stops set eta = v_eta, eta_at = now(), risk = v_risk where id = s.id;
        n_eta := n_eta + 1;
        if v_risk <> 'ok' and l.dispatch_status <> 'assigned' or (v_risk = 'late' and deadline < now() + interval '6 hours') then
          perform app.notify(l.org_id, '{dispatch.view}', 'late_risk',
            format('%s %s to %s, %s', label, case v_risk when 'late' then 'will be late' else 'may be late' end, s.city, s.state),
            format('Load %s · ETA %s CT · appointment %s CT', l.ref, to_char(v_eta at time zone 'America/Chicago', 'Mon DD HH12:MI AM'),
                   to_char(deadline at time zone 'America/Chicago', 'Mon DD HH12:MI AM')),
            '/dispatch/loads/' || l.id, case v_risk when 'late' then 'high' else 'warn' end, 'risk:' || s.id || ':' || v_risk);
        end if;
      end if;
    else
      if d > radius * 1.5 then
        select max(ts) into last_inside from gps_positions g
         where g.truck_id = l.truck_id and g.ts >= s.arrived_at and app.miles(g.lat, g.lon, s.lat, s.lon) <= radius;
        update load_stops set departed_at = coalesce(last_inside, p.ts) where id = s.id;
        insert into load_events (org_id, load_id, kind, body, source, user_id)
        values (l.org_id, l.id, 'stop', format('Left %s #%s (%s, %s) — by GPS', s.kind, s.seq, s.city, s.state), 'gps', null);
        update loads set dispatch_status = case
                 when s.kind = 'delivery' and not exists (select 1 from load_stops where load_id = l.id and seq > s.seq) then 'delivered'
                 when s.kind = 'pickup' then 'picked_up' else 'in_transit' end
         where id = l.id;
        if s.kind = 'delivery' then
          perform app.notify(l.org_id, '{dispatch.view}', 'stop_update', format('%s delivered in %s, %s', label, s.city, s.state),
            'Load ' || l.ref || ' · waiting for POD', '/dispatch/loads/' || l.id, 'info', 'dep:' || s.id);
        end if;
        n_dep := n_dep + 1;
      elsif now() - s.arrived_at > make_interval(secs => (app.setting_num(l.org_id, 'detention_free_hours', 2) * 3600)::int) then
        perform app.notify(l.org_id, '{dispatch.view,finance.view}', 'detention',
          format('%s waiting %s h at %s, %s', label, round(extract(epoch from now() - s.arrived_at) / 3600, 1), s.city, s.state),
          'Load ' || l.ref || ' · possible detention — check with the broker', '/dispatch/loads/' || l.id, 'warn',
          'det:' || s.id || ':' || floor(extract(epoch from now() - s.arrived_at) / 3600));
      end if;
    end if;
  end loop;
  return jsonb_build_object('arrivals', n_arr, 'departures', n_dep, 'etas', n_eta, 'odometers', n_odo);
end $$;

-- Reminders that come from the state of the data (worker runs this every few minutes).
create or replace function app.make_notifications() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; bucket int;
begin
  -- expiring registrations, insurance, inspections, CDLs, medical cards, documents: 30 / 14 / 7 / 0 days
  for r in
    select t.org_id, 'Truck ' || t.unit_no label, x.item, x.d, '/trucks/' || t.id link, '{fleet.view}'::text[] perms
      from trucks t cross join lateral (values ('registration', t.registration_expires), ('insurance', t.insurance_expires),
                                               ('annual inspection', t.inspection_expires)) x(item, d)
     where t.active and x.d is not null and x.d <= current_date + 30
    union all
    select p.org_id, p.full_name, x.item, x.d, '/people/' || p.id, '{drivers.view}'
      from people p cross join lateral (values ('CDL', p.license_expires), ('medical card', p.medical_card_expires)) x(item, d)
     where p.active and p.status = 'active' and x.d is not null and x.d <= current_date + 30
    union all
    select dc.org_id, dc.title, 'document', dc.expires_on, '/documents', '{documents.view}'
      from documents dc where not dc.archived and dc.expires_on is not null and dc.expires_on <= current_date + 30
       and not exists (select 1 from documents nw where nw.replaces_id = dc.id)
  loop
    bucket := case when r.d < current_date then 0 when r.d <= current_date + 7 then 7 when r.d <= current_date + 14 then 14 else 30 end;
    n := n + app.notify(r.org_id, r.perms, 'expiring',
      case when r.d < current_date then r.label || ': ' || r.item || ' expired' else r.label || ': ' || r.item || ' expires ' || to_char(r.d, 'Mon DD') end,
      case when r.d < current_date then 'Expired ' || (current_date - r.d) || ' days ago' else 'In ' || (r.d - current_date) || ' days' end,
      r.link, case bucket when 0 then 'high' when 7 then 'warn' else 'info' end,
      'exp:' || md5(r.label || r.item) || ':' || bucket);
  end loop;

  -- delivered more than 24 h ago and no POD / BOL attached
  for r in
    select l.org_id, l.id, coalesce(l.load_number, l.trip_id) ref, t.unit_no
      from loads l left join trucks t on t.id = l.truck_id
     where l.source = 'dispatch' and l.dispatch_status in ('delivered','completed') and l.delivered_at between now() - interval '14 days' and now() - interval '24 hours'
       and not exists (select 1 from documents dc where dc.load_id = l.id and dc.doc_type in ('pod','bol') and not dc.archived)
  loop
    n := n + app.notify(r.org_id, '{dispatch.view}', 'pod_missing', 'No POD yet for load ' || r.ref,
      coalesce('Truck ' || r.unit_no || ' · ', '') || 'delivered over a day ago — ask the driver for the signed BOL/POD', '/dispatch/loads/' || r.id, 'warn', 'pod:' || r.id);
  end loop;

  -- AI inbox: one notification per item waiting
  for r in select i.org_id, i.id, i.title, i.kind from ai_inbox i where i.status = 'new' and i.created_at > now() - interval '3 days' loop
    n := n + app.notify(r.org_id, case r.kind when 'payment' then '{finance.view}'::text[] else '{dispatch.view}'::text[] end, 'ai_inbox',
      'AI inbox: ' || r.title, 'Waiting for someone to check and approve', '/inbox/' || r.id, 'info', 'inbox:' || r.id);
  end loop;

  -- maintenance due / overdue
  for r in select p.org_id, md.plan_id, md.truck_id, md.unit_no, md.title, md.status, md.miles_left, md.days_left
             from maintenance_due md join maintenance_plans p on p.id = md.plan_id where md.status in ('due_soon','overdue') loop
    n := n + app.notify(r.org_id, '{maintenance.view,fleet.view}', 'maintenance_due',
      'Truck ' || r.unit_no || ': ' || r.title || case r.status when 'overdue' then ' overdue' else ' due soon' end,
      concat_ws(' · ', case when r.miles_left is not null then round(r.miles_left) || ' miles left' end,
                       case when r.days_left is not null then r.days_left || ' days left' end),
      '/maintenance?truck=' || r.truck_id, case r.status when 'overdue' then 'high' else 'warn' end, 'maint:' || r.plan_id || ':' || r.status);
  end loop;

  -- new money-leak alerts: one summary per day
  for r in select org_id, count(*) c, count(*) filter (where severity = 'high') hi from alerts
            where status = 'open' and created_at::date = current_date group by org_id loop
    n := n + app.notify(r.org_id, '{alerts.view}', 'alerts', r.c || ' new alert' || case when r.c = 1 then '' else 's' end || ' today',
      case when r.hi > 0 then r.hi || ' high priority' else 'Review them on the Alerts page' end, '/alerts', case when r.hi > 0 then 'warn' else 'info' end,
      'alerts:' || current_date);
  end loop;

  -- drivers: their new load assignments (portal)
  for r in select l.org_id, l.id, coalesce(l.load_number, l.trip_id) ref, u.id uid, l.origin_city, l.origin_state, l.dest_city, l.dest_state, l.pu_date
             from loads l join users u on u.person_id = l.person_id and u.active
            where l.dispatch_status in ('assigned','dispatched') and l.updated_at > now() - interval '2 days' loop
    n := n + app.notify(r.org_id, '{}', 'load_assigned', 'New load ' || r.ref,
      format('%s, %s → %s, %s · pickup %s', r.origin_city, r.origin_state, r.dest_city, r.dest_state, to_char(r.pu_date, 'Mon DD')),
      '/portal', 'info', 'assigned:' || r.id, r.uid);
  end loop;
  return jsonb_build_object('notifications', n);
end $$;

-- Old notifications are cleared after 60 days (read) / 120 days (unread)
create or replace function app.prune_notifications() returns int
language sql security definer set search_path = public as $$
  with d as (delete from notifications where (read_at is not null and created_at < now() - interval '60 days') or created_at < now() - interval '120 days' returning 1)
  select count(*)::int from d
$$;

-- ───────────── security for new tables ─────────────
select app.secure('facilities',        '{dispatch.view,fleet.view}', '{dispatch.edit,dispatch.create,fleet.edit}');
select app.secure('shops',             '{maintenance.view,fleet.view,finance.view}', '{maintenance.edit,maintenance.create,fleet.edit}');
select app.secure('maintenance_plans', '{maintenance.view,fleet.view}', '{maintenance.edit,maintenance.create}');
select app.secure('service_records',   '{maintenance.view,fleet.view,finance.view}', '{maintenance.edit,maintenance.create}');
grant select, insert, update, delete on facilities, shops, maintenance_plans, service_records to abn_app;
grant select on maintenance_due to abn_app;

do $$
declare t text;
begin
  foreach t in array array['facilities','shops','maintenance_plans','service_records'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function app.touch()', t, t);
    execute format('create trigger %I_audit after insert or update or delete on %I for each row execute function app.audit()', t, t);
  end loop;
end $$;
create trigger maintenance_plans_same_org before insert or update on maintenance_plans for each row execute function app.check_org_refs('truck_id:trucks');
create trigger service_records_same_org before insert or update on service_records
  for each row execute function app.check_org_refs('truck_id:trucks','plan_id:maintenance_plans','shop_id:shops','document_id:documents');
create trigger load_stops_facility_same_org before insert or update on load_stops for each row execute function app.check_org_refs('facility_id:facilities');

-- live signals
do $$
declare x text[];
begin
  foreach x slice 1 in array array[
    array['loads','loads'], array['load_stops','loads'], array['load_events','loads'], array['gps_positions','gps'],
    array['alerts','alerts'], array['ai_inbox','inbox'], array['notifications','notifications'], array['documents','documents'],
    array['trucks','fleet'], array['service_records','fleet'], array['maintenance_plans','fleet'], array['invoices','finance'],
    array['customer_payments','finance']] loop
    execute format('create trigger %I_live after insert or update or delete on %I for each row execute function app.live_notify(%L)', x[1], x[1], x[2]);
  end loop;
end $$;

-- default settings for existing companies
insert into settings (org_id, key, value)
select o.id, k, v from orgs o cross join (values ('geofence_miles', '0.5'::jsonb), ('detention_free_hours', '2'), ('gps_silent_minutes', '30'), ('dwell_minutes', '3')) s(k, v)
on conflict do nothing;

grant execute on all functions in schema app to abn_app;
revoke execute on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;

-- The demo GPS simulator only runs when this is true (database named abn_demo AND marked demo)
create or replace function app.is_demo() returns boolean
language sql stable security definer set search_path = public as $$
  select current_database() = 'abn_demo' and exists (select 1 from settings where key = 'demo' and value = 'true'::jsonb)
$$;
grant execute on function app.is_demo() to abn_app;
