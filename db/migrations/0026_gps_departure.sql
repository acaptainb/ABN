-- GPS no longer marks a truck as gone right after a person taps "Arrived".
-- Before: any position outside the stop's circle counted as a departure, even one from before the tap,
-- so a load could be marked delivered by itself with a "left" time earlier than its "arrived" time.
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
      -- A person may tap "Arrived" while GPS is old or the pin is off. GPS can only say the truck left after it has seen it there.
      select max(ts) into last_inside from gps_positions g
       where g.truck_id = l.truck_id and g.ts >= s.arrived_at - interval '30 minutes' and app.miles(g.lat, g.lon, s.lat, s.lon) <= radius;
      if d > radius * 1.5 and last_inside is not null and p.ts > s.arrived_at then
        update load_stops set departed_at = greatest(last_inside, s.arrived_at) where id = s.id;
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
      elsif d <= 25 and now() - s.arrived_at > make_interval(secs => (app.setting_num(l.org_id, 'detention_free_hours', 2) * 3600)::int) then
        perform app.notify(l.org_id, '{dispatch.view,finance.view}', 'detention',
          format('%s waiting %s h at %s, %s', label, round(extract(epoch from now() - s.arrived_at) / 3600, 1), s.city, s.state),
          'Load ' || l.ref || ' · possible detention — check with the broker', '/dispatch/loads/' || l.id, 'warn',
          'det:' || s.id || ':' || floor(extract(epoch from now() - s.arrived_at) / 3600));
      end if;
    end if;
  end loop;
  return jsonb_build_object('arrivals', n_arr, 'departures', n_dep, 'etas', n_eta, 'odometers', n_odo);
end $$;

revoke execute on all functions in schema app from public;
