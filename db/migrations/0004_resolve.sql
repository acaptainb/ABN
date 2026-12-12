-- Resolution and categorization live in the database so the web app and the
-- importers use exactly the same logic (§8.5, §8.7).

-- Fuel: card last 4 + date → fuel_cards → truck/person
create or replace function app.resolve_fuel() returns int
language plpgsql as $$
declare n int;
begin
  update fuel_tx f
     set truck_id = c.truck_id, person_id = coalesce(f.person_id, c.person_id)
    from fuel_cards c
   where f.truck_id is null
     and lower(c.provider) = lower(f.provider) and c.last4 = f.card_last4
     and (f.ts at time zone 'America/Chicago')::date between c.start_date and coalesce(c.end_date, 'infinity')
     and c.truck_id is not null;
  get diagnostics n = row_count;
  return n;
end $$;

-- Name as written on a load sheet → person (full name or any alias, ignoring case and dots)
create or replace function app.match_person(p_name text, p_entity bigint) returns bigint
language sql stable as $$
  with norm as (select regexp_replace(lower(trim(p_name)), '[^a-z ]', '', 'g') n)
  select p.id from people p, norm
   where norm.n <> ''
     and (regexp_replace(lower(p.full_name), '[^a-z ]', '', 'g') = norm.n
          or exists (select 1 from unnest(p.aliases) a where regexp_replace(lower(a), '[^a-z ]', '', 'g') = norm.n))
   order by (p.entity_id = p_entity) desc, p.active desc
   limit 1
$$;

-- Loads: dispatched name → person → assignment on pickup date → truck (and the reverse)
create or replace function app.resolve_loads() returns int
language plpgsql as $$
declare n int; m int;
begin
  update loads l set person_id = app.match_person(l.dispatched_name, l.entity_id)
   where l.person_id is null and l.dispatched_name is not null
     and app.match_person(l.dispatched_name, l.entity_id) is not null;
  get diagnostics n = row_count;

  update loads l set truck_id = a.truck_id
    from truck_assignments a
   where l.truck_id is null and l.person_id = a.person_id
     and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity');
  get diagnostics m = row_count; n := n + m;

  -- Truck known but nobody named: take the solo driver on that date
  update loads l set person_id = a.person_id
    from truck_assignments a
   where l.person_id is null and l.truck_id = a.truck_id and a.seat = 'solo'
     and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity');
  get diagnostics m = row_count;
  return n + m;
end $$;

-- ELD miles are keyed by device id at import time; nothing to resolve later.

-- Bank: first active rule by priority wins; never touches rows a human categorized.
create or replace function app.apply_rules() returns int
language plpgsql as $$
declare n int;
begin
  update bank_tx t
     set category_id = r.category_id,
         truck_id = coalesce(t.truck_id, r.truck_id),
         entity_id = coalesce(t.entity_id, r.entity_id, a.entity_id),
         is_personal = t.is_personal or r.is_personal,
         categorized_by = 'rule',
         rule_id = r.id
    from bank_accounts a,
         lateral (select cr.* from category_rules cr
                   where cr.active
                     and case cr.match_field when 'payee' then coalesce(t.payee, '') else t.description end
                         ilike '%' || cr.pattern || '%'
                   order by cr.priority, cr.id limit 1) r
   where a.id = t.account_id and t.category_id is null;
  get diagnostics n = row_count;

  -- Accounts tied to one company: stamp the company even when uncategorized
  update bank_tx t set entity_id = a.entity_id from bank_accounts a
   where a.id = t.account_id and t.entity_id is null and a.entity_id is not null;
  return n;
end $$;

create or replace function app.test_rule(p_description text, p_payee text default null)
returns table (rule_id bigint, pattern text, match_field text, category text, priority int)
language sql stable as $$
  select cr.id, cr.pattern, cr.match_field, c.name, cr.priority
    from category_rules cr join categories c on c.id = cr.category_id
   where cr.active and case cr.match_field when 'payee' then coalesce(p_payee, '') else p_description end
         ilike '%' || cr.pattern || '%'
   order by cr.priority, cr.id
$$;

create or replace function app.resolve_all() returns jsonb
language plpgsql as $$
begin
  return jsonb_build_object('fuel', app.resolve_fuel(), 'loads', app.resolve_loads(), 'bank', app.apply_rules());
end $$;

-- GPS feed: called by the token-protected ingest endpoint. No user session needed.
create or replace function app.ingest_gps(p_device text, p_ts timestamptz, p_lat numeric, p_lon numeric,
                                          p_speed numeric, p_heading numeric, p_odometer numeric, p_source text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare t bigint;
begin
  if p_lat not between -90 and 90 or p_lon not between -180 and 180 then return false; end if;
  select id into t from trucks where gps_device_id = p_device or eld_device_id = p_device limit 1;
  insert into gps_positions (truck_id, device_id, ts, lat, lon, speed_mph, heading, odometer, source)
  values (t, p_device, p_ts, p_lat, p_lon, p_speed, p_heading, p_odometer, coalesce(p_source, 'other'))
  on conflict (device_id, ts) do nothing;
  return true;
end $$;
revoke all on function app.ingest_gps(text, timestamptz, numeric, numeric, numeric, numeric, numeric, text) from public;
grant execute on all functions in schema app to abn_app;
