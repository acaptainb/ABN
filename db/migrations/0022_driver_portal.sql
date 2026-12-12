-- Driver portal (rev 2, Phase 1 item 8): a driver sees only their own work — enforced in the database.
-- Extra *permissive* read policies for users holding portal.view, limited to their own driver record
-- (users.person_id). Office roles keep their existing policies; these only add rows for drivers.
set client_min_messages = warning;

create or replace function app.person_id() returns bigint
language sql stable security definer set search_path = public as $$
  select person_id from users where id = app.uid() and active
$$;

-- Loads this driver is on: as the load's driver, or assigned to its truck on the pickup date (team driving).
create or replace function app.my_load_ids() returns setof bigint
language sql stable security definer set search_path = public as $$
  select l.id from loads l
   where app.person_id() is not null and l.org_id = app.org_id()
     and (l.person_id = app.person_id()
          or exists (select 1 from truck_assignments a where a.truck_id = l.truck_id and a.person_id = app.person_id()
                       and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')))
$$;

create policy loads_portal on loads for select
  using ((select app.can('portal.view')) and id in (select app.my_load_ids()));
create policy load_stops_portal on load_stops for select
  using ((select app.can('portal.view')) and load_id in (select app.my_load_ids()));
create policy load_events_portal on load_events for select
  using ((select app.can('portal.view')) and load_id in (select app.my_load_ids()) and kind in ('status','stop','document','note'));
create policy load_events_portal_insert on load_events for insert
  with check ((select app.can('portal.view')) and org_id = (select app.org_id()) and load_id in (select app.my_load_ids()) and kind = 'note' and source = 'driver');
create or replace function app.my_truck_ids() returns setof bigint
language sql stable security definer set search_path = public as $$
  select truck_id from loads where id in (select app.my_load_ids()) and truck_id is not null
  union
  select truck_id from truck_assignments where person_id = app.person_id() and current_date between start_date and coalesce(end_date, 'infinity')
$$;
create policy trucks_portal on trucks for select
  using ((select app.can('portal.view')) and id in (select app.my_truck_ids()));
create policy people_portal on people for select
  using ((select app.can('portal.view')) and id = (select app.person_id()));
create policy documents_portal on documents for select
  using ((select app.can('portal.view')) and not archived
         and (load_id in (select app.my_load_ids()) or (person_id = (select app.person_id()) and category = 'driver')));
create policy documents_portal_insert on documents for insert
  with check ((select app.can('portal.view')) and org_id = (select app.org_id()) and source = 'driver'
              and (load_id in (select app.my_load_ids()) or (load_id is null and person_id = (select app.person_id()))));
-- settlements: only approved or paid ones (drafts are the office's work in progress)
create policy settlements_portal on settlements for select
  using ((select app.can('portal.view')) and person_id = (select app.person_id()) and status in ('approved','paid'));
create policy settlement_lines_portal on settlement_lines for select
  using ((select app.can('portal.view')) and settlement_id in (select id from settlements where person_id = (select app.person_id()) and status in ('approved','paid')));
create policy person_ledger_portal on person_ledger for select
  using ((select app.can('portal.view')) and person_id = (select app.person_id()));

-- One-tap Arrived / Left from the driver's phone. A function (not an update policy) so a driver
-- can set only these two times on their own stops — never appointments, addresses or money.
create or replace function app.driver_stop(p_stop bigint, p_which text, p_lat numeric, p_lon numeric) returns text
language plpgsql security definer set search_path = public as $$
declare s record; dist numeric; nxt text;
begin
  if not app.can('portal.view') or app.person_id() is null then raise exception 'Only drivers can do this'; end if;
  select st.*, l.org_id lorg into s from load_stops st join loads l on l.id = st.load_id
   where st.id = p_stop and st.load_id in (select app.my_load_ids());
  if s.id is null then raise exception 'That stop is not on one of your loads'; end if;
  if p_which not in ('arrived','departed') then raise exception 'bad action'; end if;
  if p_which = 'departed' and s.arrived_at is null then raise exception 'Tap Arrived first'; end if;
  if p_lat is not null and s.lat is not null then dist := app.miles(p_lat, p_lon, s.lat, s.lon); end if;
  perform set_config('app.event_source', 'driver', true);
  if p_which = 'arrived' then
    update load_stops set arrived_at = coalesce(arrived_at, now()), arrival_source = coalesce(arrival_source, 'driver') where id = p_stop;
    nxt := case s.kind when 'pickup' then 'at_pickup' when 'delivery' then 'at_delivery' end;
  else
    update load_stops set departed_at = coalesce(departed_at, now()) where id = p_stop;
    nxt := case s.kind when 'pickup' then 'picked_up' when 'delivery' then
             case when exists (select 1 from load_stops where load_id = s.load_id and seq > s.seq) then 'in_transit' else 'delivered' end end;
  end if;
  insert into load_events (org_id, load_id, kind, body, source, user_id)
  values (s.lorg, s.load_id, 'stop', format('%s %s #%s (%s, %s) — tapped by driver%s', case p_which when 'arrived' then 'Arrived at' else 'Left' end,
          s.kind, s.seq, s.city, s.state,
          case when dist is null then '' when dist <= 1 then ' at the stop (phone location)' else format(' · phone was %s mi from the stop', round(dist, 1)) end),
          'driver', app.uid());
  if nxt is not null then
    update loads set dispatch_status = nxt where id = s.load_id and dispatch_status not in ('completed','cancelled');
  end if;
  return coalesce(nxt, p_which);
end $$;

grant execute on all functions in schema app to abn_app;
revoke execute on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;

-- A driver's message on a load, or paperwork they uploaded, reaches dispatch as a notification.
create or replace function app.driver_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare l record;
begin
  if new.source <> 'driver' then return null; end if;
  select coalesce(ld.load_number, ld.trip_id) ref, t.unit_no into l from loads ld left join trucks t on t.id = ld.truck_id where ld.id = new.load_id;
  if tg_table_name = 'load_events' and new.kind = 'note' then
    perform app.notify(new.org_id, '{dispatch.view}', 'driver_message', 'Driver message · load ' || l.ref, left(new.body, 200),
                       '/dispatch/loads/' || new.load_id, 'info', 'drvmsg:' || new.id);
  elsif tg_table_name = 'documents' and new.load_id is not null then
    perform app.notify(new.org_id, '{dispatch.view}', 'driver_message', 'Driver sent ' || replace(new.doc_type, '_', ' ') || ' · load ' || l.ref,
                       coalesce('Truck ' || l.unit_no, ''), '/dispatch/loads/' || new.load_id, 'info', 'drvdoc:' || new.id);
  end if;
  return null;
end $$;
create trigger load_events_driver after insert on load_events for each row execute function app.driver_activity();
create trigger documents_driver after insert on documents for each row execute function app.driver_activity();
grant execute on all functions in schema app to abn_app;
revoke execute on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;
