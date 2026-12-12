-- Load history is written by a trusted trigger (any role that may change a load gets its history logged),
-- and imported loads don't log automatic driver/truck matching as "assignment changes".
create or replace function app.log_load_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.dispatch_status is distinct from old.dispatch_status then
    insert into load_events (org_id, load_id, kind, from_status, to_status, body, source, user_id)
    values (new.org_id, new.id, 'status', old.dispatch_status, new.dispatch_status, new.updated_note,
            coalesce(nullif(current_setting('app.event_source', true), ''), 'dispatch'), app.uid());
    if new.dispatch_status = 'delivered' and new.delivered_at is null then new.delivered_at := now(); end if;
    if new.dispatch_status = 'completed' and new.completed_at is null then new.completed_at := now(); end if;
  end if;
  if old.batch_id is null and (new.truck_id, new.person_id) is distinct from (old.truck_id, old.person_id) then
    insert into load_events (org_id, load_id, kind, body, source, user_id)
    values (new.org_id, new.id, 'assign',
            'Assigned to ' || coalesce((select unit_no from trucks where id = new.truck_id), 'no truck') || ' · ' ||
            coalesce((select full_name from people where id = new.person_id), 'no driver'),
            coalesce(nullif(current_setting('app.event_source', true), ''), 'dispatch'), app.uid());
  end if;
  new.updated_note := null;
  return new;
end $$;
