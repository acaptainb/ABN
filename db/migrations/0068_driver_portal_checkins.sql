-- Driver portal structured check-ins & phone location (G10 + G9):
-- Reuses loads (trailer_id, seal_number, weight_lbs, reefer_temp_f), trailers, load_stops,
-- load_expenses (lumper), load_events (check_call), documents, trucks.odometer, and service_records.
-- Adds only the missing pieces/dock/availability columns, phone GPS source, and driver-scoped RLS/RPCs.
set client_min_messages = warning;

alter table loads
  add column if not exists pieces int check (pieces is null or pieces >= 0);

alter table load_stops
  add column if not exists dock_door text,
  add column if not exists stop_stage text check (stop_stage is null or stop_stage in ('waiting','loading'));

alter table people
  add column if not exists ready_for_load boolean,
  add column if not exists hos_hours_left numeric(4,1) check (hos_hours_left is null or (hos_hours_left >= 0 and hos_hours_left <= 70)),
  add column if not exists preferred_next_area text,
  add column if not exists availability_updated_at timestamptz;

-- Allow drivers to read their own check_call events, read active trailers, and attach truck problem photos.
drop policy if exists load_events_portal on load_events;
create policy load_events_portal on load_events for select
  using ((select app.can('portal.view')) and load_id in (select app.my_load_ids()) and kind in ('status','stop','document','note','check_call'));

drop policy if exists load_expenses_portal on load_expenses;
create policy load_expenses_portal on load_expenses for select
  using ((select app.can('portal.view')) and load_id in (select app.my_load_ids()) and kind = 'lumper');

drop policy if exists trailers_portal on trailers;
create policy trailers_portal on trailers for select
  using ((select app.can('portal.view')) and org_id = (select app.org_id()));

drop policy if exists documents_portal on documents;
create policy documents_portal on documents for select
  using ((select app.can('portal.view')) and not archived
         -- money papers stay hidden (0050); of a truck's papers, only the photos drivers sent
         and ((load_id in (select app.my_load_ids()) and category <> 'financial'
               and coalesce(doc_type, 'other') not in ('rate_con','load_confirmation','invoice','payment','settlement','financial_report','accounting_report'))
              or (person_id = (select app.person_id()) and category = 'driver')
              or (category = 'truck' and source = 'driver' and truck_id in (select app.my_truck_ids()))));

drop policy if exists documents_portal_insert on documents;
create policy documents_portal_insert on documents for insert
  with check ((select app.can('portal.view')) and org_id = (select app.org_id()) and source = 'driver'
              and (load_id in (select app.my_load_ids())
                   or (load_id is null and category = 'driver' and person_id = (select app.person_id()))
                   or (load_id is null and category = 'truck' and truck_id in (select app.my_truck_ids()))));

-- Pickup details: trailer number, seal number, pieces, weight, reefer set temperature.
create or replace function app.driver_pickup_info(
  p_load bigint,
  p_trailer text default null,
  p_seal text default null,
  p_pieces int default null,
  p_weight numeric default null,
  p_reefer_temp smallint default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_person bigint := app.person_id();
  v_org bigint := app.org_id();
  v_trailer_txt text := nullif(left(trim(coalesce(p_trailer, '')), 40), '');
  v_seal text := nullif(left(trim(coalesce(p_seal, '')), 60), '');
  v_trailer_id bigint;
  v_ref text;
  v_parts text[] := '{}';
begin
  if not app.can('portal.view') or v_person is null then
    raise exception 'Only drivers can do this';
  end if;
  if p_load is null or p_load not in (select app.my_load_ids()) then
    raise exception 'That load is not one of yours';
  end if;
  if p_pieces is not null and p_pieces < 0 then
    raise exception 'Pieces cannot be negative';
  end if;
  if p_weight is not null and p_weight < 0 then
    raise exception 'Weight cannot be negative';
  end if;

  if v_trailer_txt is not null then
    select tr.id into v_trailer_id
      from trailers tr
     where tr.org_id = v_org and tr.active and lower(tr.number) = lower(v_trailer_txt)
     limit 1;
  end if;

  update loads
     set trailer_id    = coalesce(v_trailer_id, trailer_id),
         seal_number   = coalesce(v_seal, seal_number),
         pieces        = coalesce(p_pieces, pieces),
         weight_lbs    = coalesce(p_weight, weight_lbs),
         reefer_temp_f = coalesce(p_reefer_temp, reefer_temp_f)
   where id = p_load and org_id = v_org
   returning coalesce(load_number, trip_id) into v_ref;

  if v_trailer_txt is not null then v_parts := v_parts || ('Trailer ' || v_trailer_txt); end if;
  if v_seal is not null then v_parts := v_parts || ('Seal ' || v_seal); end if;
  if p_pieces is not null then v_parts := v_parts || (p_pieces || ' pcs'); end if;
  if p_weight is not null then v_parts := v_parts || (round(p_weight)::text || ' lbs'); end if;
  if p_reefer_temp is not null then v_parts := v_parts || ('Reefer ' || p_reefer_temp::text || '°F'); end if;

  if array_length(v_parts, 1) is null then
    raise exception 'Enter at least one pickup detail';
  end if;

  insert into load_events (org_id, load_id, kind, body, source, user_id)
  values (v_org, p_load, 'check_call', 'Pickup info: ' || array_to_string(v_parts, ' · '), 'driver', app.uid());

  perform app.notify(
    v_org,
    '{dispatch.view}',
    'driver_message',
    'Pickup info · load ' || v_ref,
    array_to_string(v_parts, ' · '),
    '/dispatch/loads/' || p_load,
    'info',
    'drvpu:' || p_load || ':' || extract(epoch from now())::bigint
  );
end $$;

-- Road / stop / delivery check-in: on-time vs late, waiting/loading + dock door, damage/shortage, lumper amount.
create or replace function app.driver_check_call(
  p_load bigint,
  p_stop bigint default null,
  p_road_state text default null,
  p_late_min int default null,
  p_reason text default null,
  p_stop_stage text default null,
  p_dock_door text default null,
  p_damage_note text default null,
  p_lumper_cents bigint default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_person bigint := app.person_id();
  v_org bigint := app.org_id();
  v_ref text;
  v_reason text := nullif(left(trim(coalesce(p_reason, '')), 300), '');
  v_door text := nullif(left(trim(coalesce(p_dock_door, '')), 40), '');
  v_damage text := nullif(left(trim(coalesce(p_damage_note, '')), 500), '');
  v_stage text := nullif(trim(coalesce(p_stop_stage, '')), '');
  v_road text := nullif(trim(coalesce(p_road_state, '')), '');
  v_parts text[] := '{}';
  v_sev text := 'info';
  v_lumper_doc bigint := null;
  v_lumper_exp bigint := null;
begin
  if not app.can('portal.view') or v_person is null then
    raise exception 'Only drivers can do this';
  end if;
  if p_load is null or p_load not in (select app.my_load_ids()) then
    raise exception 'That load is not one of yours';
  end if;
  if v_road is not null and v_road not in ('on_time','late') then
    raise exception 'Invalid road status';
  end if;
  if v_stage is not null and v_stage not in ('waiting','loading') then
    raise exception 'Invalid stop stage';
  end if;
  if p_lumper_cents is not null and p_lumper_cents < 0 then
    raise exception 'Lumper amount cannot be negative';
  end if;

  select coalesce(load_number, trip_id) into v_ref from loads where id = p_load and org_id = v_org;

  if p_stop is not null then
    if not exists (select 1 from load_stops where id = p_stop and load_id = p_load and org_id = v_org) then
      raise exception 'That stop is not on this load';
    end if;
    if v_stage is not null or v_door is not null then
      update load_stops
         set stop_stage = coalesce(v_stage, stop_stage),
             dock_door  = coalesce(v_door, dock_door)
       where id = p_stop and load_id = p_load;
    end if;
  end if;

  if p_lumper_cents is not null then
    select id into v_lumper_doc
      from documents
     where org_id = v_org and load_id = p_load and doc_type = 'lumper' and not archived
     order by created_at desc, id desc limit 1;

    select id into v_lumper_exp
      from load_expenses
     where org_id = v_org and load_id = p_load and kind = 'lumper' and note = 'Driver reported'
     order by id asc limit 1;

    if v_lumper_exp is not null then
      update load_expenses
         set amount_cents = p_lumper_cents,
             document_id  = coalesce(document_id, v_lumper_doc),
             updated_at   = now(),
             updated_by   = app.uid()
       where id = v_lumper_exp;
    elsif p_lumper_cents > 0 and not exists (
      select 1 from load_expenses
       where org_id = v_org and load_id = p_load and kind = 'lumper' and amount_cents = p_lumper_cents
    ) then
      insert into load_expenses (org_id, load_id, kind, amount_cents, paid_by, billable, reimburse, document_id, note, created_at, created_by)
      values (v_org, p_load, 'lumper', p_lumper_cents, 'company', true, false, v_lumper_doc, 'Driver reported', now(), app.uid());
    end if;
  end if;

  if v_road = 'on_time' then
    v_parts := v_parts || 'On time';
  elsif v_road = 'late' then
    v_sev := 'warn';
    v_parts := v_parts || (
      'Running late'
      || case when p_late_min is not null and p_late_min > 0 then ' +' || p_late_min || ' min' else '' end
      || case when v_reason is not null then ' (' || v_reason || ')' else '' end
    );
  end if;
  if v_stage is not null then
    v_parts := v_parts || initcap(v_stage);
  end if;
  if v_door is not null then
    v_parts := v_parts || ('Dock ' || v_door);
  end if;
  if v_damage is not null then
    v_sev := 'warn';
    v_parts := v_parts || ('Damage/shortage: ' || v_damage);
  end if;
  if p_lumper_cents is not null then
    v_parts := v_parts || ('Lumper $' || to_char(p_lumper_cents / 100.0, 'FM9999990.00'));
  end if;

  if array_length(v_parts, 1) is null then
    raise exception 'Choose at least one update';
  end if;

  insert into load_events (org_id, load_id, kind, body, source, user_id)
  values (v_org, p_load, 'check_call', array_to_string(v_parts, ' · '), 'driver', app.uid());

  perform app.notify(
    v_org,
    '{dispatch.view}',
    'driver_message',
    'Driver check-in · load ' || v_ref,
    array_to_string(v_parts, ' · '),
    '/dispatch/loads/' || p_load,
    v_sev,
    'drvcc:' || p_load || ':' || extract(epoch from now())::bigint
  );
end $$;

-- Empty / availability update: ready for next load, hours left, preferred destination.
create or replace function app.driver_empty_status(
  p_ready boolean,
  p_hours_left numeric default null,
  p_next_area text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_person bigint := app.person_id();
  v_org bigint := app.org_id();
  v_name text;
  v_area text := nullif(left(trim(coalesce(p_next_area, '')), 120), '');
  v_summary text;
begin
  if not app.can('portal.view') or v_person is null then
    raise exception 'Only drivers can do this';
  end if;
  if p_hours_left is not null and (p_hours_left < 0 or p_hours_left > 70) then
    raise exception 'Hours left must be between 0 and 70';
  end if;

  update people
     set ready_for_load          = p_ready,
         hos_hours_left          = p_hours_left,
         preferred_next_area     = v_area,
         availability_updated_at = now()
   where id = v_person and org_id = v_org
   returning full_name into v_name;

  v_summary := case when p_ready then 'Ready for next load' else 'Not ready yet' end
    || case when p_hours_left is not null then ' · ' || p_hours_left::text || 'h left' else '' end
    || case when v_area is not null then ' · prefers ' || v_area else '' end;

  perform app.notify(
    v_org,
    '{dispatch.view}',
    'driver_message',
    v_name || ' · ' || case when p_ready then 'Ready' else 'Availability' end,
    v_summary,
    '/people/' || v_person,
    'info',
    'drvempty:' || v_person || ':' || extract(epoch from now())::bigint
  );
end $$;

-- Daily truck update: odometer + optional truck problem (with optional uploaded photo document_id).
create or replace function app.driver_daily_report(
  p_odometer numeric default null,
  p_problem_title text default null,
  p_problem_notes text default null,
  p_document_id bigint default null
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_person bigint := app.person_id();
  v_org bigint := app.org_id();
  v_truck_id bigint;
  v_unit text;
  v_title text := nullif(left(trim(coalesce(p_problem_title, '')), 180), '');
  v_notes text := nullif(left(trim(coalesce(p_problem_notes, '')), 1000), '');
  v_doc bigint := null;
  v_sr_id bigint := 0;
  v_today date := (now() at time zone app.org_tz(v_org))::date;
begin
  if not app.can('portal.view') or v_person is null then
    raise exception 'Only drivers can do this';
  end if;

  select t.id, t.unit_no into v_truck_id, v_unit
    from truck_assignments a join trucks t on t.id = a.truck_id
   where a.org_id = v_org and a.person_id = v_person
     and current_date between a.start_date and coalesce(a.end_date, 'infinity')
   order by a.start_date desc limit 1;

  if v_truck_id is null then
    select t.id, t.unit_no into v_truck_id, v_unit
      from loads l join trucks t on t.id = l.truck_id
     where l.id in (select app.my_load_ids()) and l.truck_id is not null
     order by l.pu_date desc, l.id desc limit 1;
  end if;

  if v_truck_id is null then
    raise exception 'No truck is assigned to you right now';
  end if;

  if p_odometer is not null then
    if p_odometer <= 0 or p_odometer > 5000000 then
      raise exception 'Enter a valid odometer reading';
    end if;
    update trucks
       set odometer    = greatest(coalesce(odometer, 0), p_odometer),
           odometer_at = v_today
     where id = v_truck_id and org_id = v_org;
  end if;

  if p_document_id is not null then
    select id into v_doc from documents
     where id = p_document_id and org_id = v_org and truck_id = v_truck_id and not archived;
  end if;

  if v_title is not null then
    insert into service_records (org_id, truck_id, kind, title, opened_on, odometer, document_id, out_of_service, notes)
    values (v_org, v_truck_id, 'repair', v_title, v_today, p_odometer, v_doc, false, v_notes)
    returning id into v_sr_id;

    perform app.notify(
      v_org,
      '{fleet.view,maintenance.view,dispatch.view}',
      'maintenance_due',
      'Truck ' || v_unit || ' problem reported',
      v_title || coalesce(' — ' || left(v_notes, 140), ''),
      '/trucks/' || v_truck_id,
      'warn',
      'drvsr:' || v_sr_id
    );
  elsif p_odometer is null then
    raise exception 'Enter odometer or describe the truck problem';
  end if;

  return v_sr_id;
end $$;

-- G9: allow driver phone GPS fixes in gps_positions while keeping hardware ELD/GPS prioritized when fresh.
alter table gps_positions drop constraint if exists gps_positions_source_check;
alter table gps_positions
  add constraint gps_positions_source_check check (source in ('panda','traccar','other','phone'));

create index if not exists gps_positions_device_ts on gps_positions (org_id, device_id, ts desc);

drop policy if exists gps_positions_portal on gps_positions;
create policy gps_positions_portal on gps_positions for select
  using ((select app.can('portal.view')) and truck_id in (select app.my_truck_ids()));

create or replace function app.driver_gps_point(
  p_ts timestamptz,
  p_lat numeric,
  p_lon numeric,
  p_speed_mph numeric default null,
  p_heading numeric default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_person bigint := app.person_id();
  v_org bigint := app.org_id();
  v_truck_id bigint;
  v_unit text;
  v_device text;
  v_prev record;
  v_dt_sec numeric;
  v_dist numeric;
begin
  if not app.can('portal.view') or v_person is null then
    raise exception 'Only drivers can do this';
  end if;
  if p_ts is null or p_lat is null or p_lon is null then
    return jsonb_build_object('accepted', false, 'reason', 'missing_fields');
  end if;
  if p_ts > now() + interval '2 minutes' then
    return jsonb_build_object('accepted', false, 'reason', 'future_timestamp');
  end if;
  if p_ts < now() - interval '48 hours' then
    return jsonb_build_object('accepted', false, 'reason', 'too_old');
  end if;
  if p_lat not between -90 and 90 or p_lon not between -180 and 180 or (abs(p_lat) < 0.0001 and abs(p_lon) < 0.0001) then
    return jsonb_build_object('accepted', false, 'reason', 'impossible_coordinates');
  end if;
  if p_speed_mph is not null and (p_speed_mph < 0 or p_speed_mph > 120) then
    return jsonb_build_object('accepted', false, 'reason', 'impossible_speed');
  end if;
  if p_heading is not null and (p_heading < 0 or p_heading > 360) then
    return jsonb_build_object('accepted', false, 'reason', 'impossible_heading');
  end if;

  -- Pick truck strictly from the driver's active load or current truck assignment (never from request input).
  select t.id, t.unit_no into v_truck_id, v_unit
    from loads l join trucks t on t.id = l.truck_id
   where l.id in (select app.my_load_ids())
     and l.truck_id is not null
     and l.dispatch_status in ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery')
   order by case when l.dispatch_status = 'assigned' then 1 else 0 end, l.pu_date desc, l.id desc
   limit 1;

  if v_truck_id is null then
    select t.id, t.unit_no into v_truck_id, v_unit
      from truck_assignments a join trucks t on t.id = a.truck_id
     where a.org_id = v_org and a.person_id = v_person
       and current_date between a.start_date and coalesce(a.end_date, 'infinity')
     order by a.start_date desc limit 1;
  end if;

  if v_truck_id is null then
    return jsonb_build_object('accepted', false, 'reason', 'no_truck');
  end if;

  v_device := 'phone:' || v_person;

  -- Refuse too-frequent points (< 15s apart) and impossible teleport jumps (> 130 mph over > 1 mile).
  -- Bounded to +/- 1 hour around p_ts so the query stays fast via gps_positions_device_ts.
  select ts, lat, lon into v_prev
    from gps_positions
   where org_id = v_org
     and device_id = v_device
     and ts between p_ts - interval '1 hour' and p_ts + interval '1 hour'
   order by abs(extract(epoch from (ts - p_ts))) asc
   limit 1;

  if v_prev.ts is not null then
    v_dt_sec := abs(extract(epoch from (p_ts - v_prev.ts)));
    if v_dt_sec < 15 then
      return jsonb_build_object('accepted', false, 'reason', 'too_frequent');
    end if;
    if v_dt_sec <= 3600 then
      v_dist := app.miles(v_prev.lat, v_prev.lon, p_lat, p_lon);
      if v_dist > 1 and (v_dist / (v_dt_sec / 3600.0)) > 130 then
        return jsonb_build_object('accepted', false, 'reason', 'impossible_jump');
      end if;
    end if;
  end if;

  insert into gps_positions (org_id, truck_id, device_id, ts, lat, lon, speed_mph, heading, source)
  values (
    v_org,
    v_truck_id,
    v_device,
    p_ts,
    round(p_lat::numeric, 6),
    round(p_lon::numeric, 6),
    case when p_speed_mph is not null then round(p_speed_mph::numeric, 1) else null end,
    case when p_heading is not null then round(mod(p_heading::numeric, 360), 1) else null end,
    'phone'
  )
  on conflict do nothing;

  return jsonb_build_object('accepted', true, 'truck_id', v_truck_id, 'unit_no', v_unit, 'ts', p_ts);
end $$;

revoke execute on all functions in schema app from public;
grant execute on function
  app.driver_pickup_info(bigint, text, text, int, numeric, smallint),
  app.driver_check_call(bigint, bigint, text, int, text, text, text, text, bigint),
  app.driver_empty_status(boolean, numeric, text),
  app.driver_daily_report(numeric, text, text, bigint),
  app.driver_gps_point(timestamptz, numeric, numeric, numeric, numeric)
  to abn_app;
