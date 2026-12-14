-- 1. Broker tracking links: one load, read-only, no sign-in. The link is the key, so it is long, random, expires and can be turned off.
--      office:  app.create_tracking_link(load_id) → token;  update load_tracking_links set revoked_at = now() to turn it off
--      public:  app.broker_track(token) → jsonb, or null when the link is wrong, expired or turned off
--    It never shows the rate, the driver, phone numbers, street addresses, notes or anything about other loads.
-- 2. "Truck hasn't moved" notifications while on a load and away from its stops (worker, with the on-time engine).
create table load_tracking_links (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  load_id    bigint not null references loads on delete cascade,
  token      text not null unique check (length(token) >= 40),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  views      int not null default 0,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create index load_tracking_links_load on load_tracking_links (load_id);
select app.secure('load_tracking_links', '{dispatch.view}', '{dispatch.edit}');
grant select, update (revoked_at) on load_tracking_links to abn_app;        -- new links only through the function below
create trigger load_tracking_links_touch before insert or update on load_tracking_links for each row execute function app.touch();
create trigger load_tracking_links_same_org before insert or update on load_tracking_links for each row execute function app.check_org_refs('load_id:loads');

-- The load's working link, or a new one. Valid until 2 days after the planned delivery, at least 3 days from now.
create or replace function app.create_tracking_link(p_load bigint) returns text
language plpgsql security definer set search_path = public as $$
declare l record; v_token text;
begin
  if app.org_id() is null or not app.can('dispatch.edit') then raise exception 'Your role can''t share loads'; end if;
  select id, org_id, dispatch_status, coalesce(del_date, pu_date) last_day into l from loads where id = p_load and org_id = app.org_id();
  if l.id is null then raise exception 'Load not found'; end if;
  if l.dispatch_status in ('completed','cancelled') then raise exception 'This load is finished, there is nothing left to track'; end if;
  select token into v_token from load_tracking_links where load_id = l.id and revoked_at is null and expires_at > now() + interval '1 day' order by id desc limit 1;
  if v_token is not null then return v_token; end if;
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into load_tracking_links (org_id, load_id, token, expires_at)
  values (l.org_id, l.id, v_token, greatest(l.last_day + interval '3 days', now() + interval '3 days'));
  return v_token;
end $$;

create or replace function app.broker_track(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k record; l record; pos jsonb; moving boolean;
begin
  if length(coalesce(p_token, '')) < 40 then return null; end if;
  select * into k from load_tracking_links where token = p_token and revoked_at is null and expires_at > now();
  if k.id is null then return null; end if;
  select ld.id, ld.org_id, ld.truck_id, coalesce(ld.load_number, ld.trip_id) ref, ld.dispatch_status, ld.delivered_at, e.name carrier, e.usdot
    into l from loads ld join entities e on e.id = ld.entity_id where ld.id = k.load_id;
  update load_tracking_links set views = views + 1, last_seen_at = now() where id = k.id;
  -- The truck's position belongs to this load only between being sent out and delivering it; about 0.7 mile precise.
  moving := l.dispatch_status in ('dispatched','in_transit','at_pickup','picked_up','at_delivery');
  if moving then
    select jsonb_build_object('lat', round(lat, 2), 'lon', round(lon, 2), 'at', ts) into pos from gps_positions where truck_id = l.truck_id and ts > now() - interval '6 hours' order by ts desc limit 1;
  end if;
  return jsonb_build_object(
    'load_number', l.ref, 'carrier', l.carrier, 'usdot', l.usdot, 'status', l.dispatch_status, 'delivered_at', l.delivered_at, 'expires_at', k.expires_at,
    'position', pos,
    'stops', (select coalesce(jsonb_agg(jsonb_build_object('seq', s.seq, 'kind', s.kind, 'facility', s.facility, 'city', s.city, 'state', s.state,
                       'appt_start', s.appt_start, 'appt_end', s.appt_end, 'arrived_at', s.arrived_at, 'departed_at', s.departed_at,
                       'eta', case when moving and s.arrived_at is null and s.eta_at > now() - interval '1 hour' then s.eta end) order by s.seq), '[]')
                from load_stops s where s.load_id = l.id));
end $$;

create or replace function app.run_not_moving() returns int
language plpgsql security definer set search_path = public as $$
declare l record; p record; v_far timestamptz; v_since timestamptz; n int := 0;
begin
  for l in
    select ld.id, ld.org_id, ld.truck_id, coalesce(ld.load_number, ld.trip_id) ref, t.unit_no, app.setting_num(ld.org_id, 'not_moving_minutes', 45) mins,
           exists (select 1 from load_stops s where s.load_id = ld.id and s.departed_at is null and s.risk in ('at_risk','late')) tight
      from loads ld join trucks t on t.id = ld.truck_id where ld.dispatch_status in ('dispatched','in_transit','picked_up')
  loop
    select * into p from gps_positions where truck_id = l.truck_id and ts > now() - interval '20 minutes' order by ts desc limit 1;
    continue when p.id is null;
    -- waiting at a stop is detention, not a breakdown
    continue when exists (select 1 from load_stops s where s.load_id = l.id and s.lat is not null and app.miles(p.lat, p.lon, s.lat, s.lon) <= 1);
    select max(ts) into v_far from gps_positions g where g.truck_id = l.truck_id and g.ts > now() - interval '24 hours' and app.miles(g.lat, g.lon, p.lat, p.lon) > 0.5;
    select min(ts) into v_since from gps_positions g where g.truck_id = l.truck_id and g.ts > coalesce(v_far, now() - interval '24 hours');
    continue when p.ts - v_since < make_interval(mins => l.mins::int);
    -- one notice per standstill; drivers must rest, so it is only a warning when the next appointment is tight
    n := n + app.notify(l.org_id, '{dispatch.view}', 'not_moving', format('Truck %s hasn''t moved since %s CT', l.unit_no, to_char(v_since at time zone 'America/Chicago', 'HH12:MI AM')),
      'On load ' || l.ref || case when l.tight then ' · the next appointment is at risk, call the driver' else ' · may be a rest break' end,
      '/dispatch/loads/' || l.id, case when l.tight then 'warn' else 'info' end, 'still:' || l.id || ':' || extract(epoch from v_since)::bigint);
  end loop;
  return n;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.create_tracking_link(bigint), app.broker_track(text), app.run_not_moving() to abn_app;
