-- Telegram bot: what a linked chat may do, and the queue of messages the bot sends.
-- The bot has no user of its own. Every function here takes the chat, finds its active link, and works only for that
-- person's own loads. Only the worker connection may call them. Nothing here returns rates, pay or other money.
set client_min_messages = warning;

alter table documents add column telegram_link_id bigint references telegram_links;

create table telegram_outbox (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs,
  link_id    bigint not null references telegram_links on delete cascade,
  kind       text not null,                  -- detention, load_assigned: worded by the bot in the driver's language; else title + body
  title      text not null,
  body       text,
  data       jsonb not null default '{}',
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  attempts   int not null default 0,
  sent_at    timestamptz,
  error      text,
  unique (link_id, dedupe_key)
);
create index telegram_outbox_waiting on telegram_outbox (created_at) where sent_at is null;
alter table telegram_outbox enable row level security;      -- no policies and no grants: only the functions below use it
alter table telegram_outbox force row level security;

-- ───────────── who is this chat? ─────────────
create or replace function app.telegram_link(p_chat bigint) returns telegram_links
language plpgsql security definer set search_path = public as $$
declare l telegram_links;
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  select t.* into l from telegram_links t join orgs o on o.id = t.org_id and o.active
    left join users u on u.id = t.user_id left join people p on p.id = t.person_id
   where t.active and t.chat_id = p_chat
     and coalesce(u.active, true) and coalesce(p.active, true);      -- someone who left loses access at once
  if l.id is not null and (l.last_seen_at is null or l.last_seen_at < now() - interval '1 minute') then
    update telegram_links set last_seen_at = now() where id = l.id;
  end if;
  return l;
end $$;

create or replace function app.person_load_ids(p_org bigint, p_person bigint) returns setof bigint
language sql stable security definer set search_path = public as $$
  select l.id from loads l
   where p_person is not null and l.org_id = p_org
     and (l.person_id = p_person
          or exists (select 1 from truck_assignments a where a.truck_id = l.truck_id and a.person_id = p_person
                       and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')))
$$;
create or replace function app.my_load_ids() returns setof bigint
language sql stable security definer set search_path = public as $$
  select app.person_load_ids(app.org_id(), app.person_id())
$$;

-- Name, language and current loads with their stops. Null when the chat isn't linked.
create or replace function app.telegram_me(p_chat bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l telegram_links := app.telegram_link(p_chat); v_loads jsonb;
begin
  if l.id is null then return null; end if;
  select coalesce(jsonb_agg(x.j order by x.is_open desc, x.pu_date desc, x.id desc), '[]') into v_loads from (
    select ld.id, ld.pu_date, ld.dispatch_status not in ('delivered','completed') is_open,
           jsonb_build_object('id', ld.id, 'ref', coalesce(ld.load_number, ld.trip_id, '#' || ld.id), 'status', ld.dispatch_status,
             'open', ld.dispatch_status not in ('delivered','completed'), 'truck', t.unit_no, 'reefer_temp_f', ld.reefer_temp_f, 'reefer_mode', ld.reefer_mode,
             'has_pod', exists (select 1 from documents d where d.load_id = ld.id and d.doc_type in ('pod','bol') and not d.archived),
             'stops', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'facility', s.facility, 'address', s.address, 'city', s.city,
                         'state', s.state, 'appt_start', s.appt_start, 'appt_end', s.appt_end, 'arrived_at', s.arrived_at, 'departed_at', s.departed_at) order by s.seq), '[]')
                         from load_stops s where s.load_id = ld.id)) j
      from loads ld left join trucks t on t.id = ld.truck_id
     where ld.id in (select app.person_load_ids(l.org_id, l.person_id))
       and (ld.dispatch_status in ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery')
            or (ld.dispatch_status in ('delivered','completed') and ld.pu_date > current_date - 14))
     order by 3 desc, ld.pu_date desc, ld.id desc limit 6) x;
  return jsonb_build_object('link_id', l.id, 'org_id', l.org_id, 'language', l.language, 'driver', l.person_id is not null,
    'name', coalesce((select full_name from people where id = l.person_id), (select name from users where id = l.user_id), l.first_name), 'loads', v_loads);
end $$;

create or replace function app.telegram_set_language(p_chat bigint, p_language text) returns void
language plpgsql security definer set search_path = public as $$
declare l telegram_links := app.telegram_link(p_chat);
begin
  if p_language in ('tg','en') then update telegram_links set language = p_language where id = l.id; end if;
end $$;

-- From Telegram ("/stop"), or because the person blocked the bot
create or replace function app.telegram_unlink(p_chat bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  update telegram_links set active = false, revoked_at = now() where active and chat_id = p_chat;
end $$;

-- From the app: a person may always unlink their own chat (a plain update needs drivers.edit)
create or replace function app.unlink_telegram(p_link bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update telegram_links set active = false, revoked_at = now()
   where id = p_link and active and org_id = app.org_id()
     and (user_id = app.uid() or person_id = app.person_id() or app.can('drivers.edit', 'employees.edit'));
  return found;
end $$;

-- ───────────── Arrived / Left ─────────────
-- One body for the portal button and the Telegram button. Internal: callers check who is asking.
create or replace function app.stop_tap(p_org bigint, p_person bigint, p_user bigint, p_stop bigint, p_which text, p_lat numeric, p_lon numeric, p_source text) returns text
language plpgsql security definer set search_path = public as $$
declare s record; dist numeric; nxt text;
begin
  select st.*, l.org_id lorg into s from load_stops st join loads l on l.id = st.load_id
   where st.id = p_stop and st.load_id in (select app.person_load_ids(p_org, p_person));
  if s.id is null then raise exception 'That stop is not on one of your loads'; end if;
  if p_which is null or p_which not in ('arrived','departed') then raise exception 'bad action'; end if;
  if p_which = 'departed' and s.arrived_at is null then raise exception 'Tap Arrived first'; end if;
  -- a second tap (or an old button) changes nothing
  if (p_which = 'arrived' and s.arrived_at is not null) or (p_which = 'departed' and s.departed_at is not null) then return 'already'; end if;
  if p_lat is not null and s.lat is not null then dist := app.miles(p_lat, p_lon, s.lat, s.lon); end if;
  perform set_config('app.event_source', p_source, true);
  if p_which = 'arrived' then
    update load_stops set arrived_at = now(), arrival_source = p_source where id = p_stop;
    nxt := case s.kind when 'pickup' then 'at_pickup' when 'delivery' then 'at_delivery' end;
  else
    update load_stops set departed_at = now() where id = p_stop;
    nxt := case s.kind when 'pickup' then 'picked_up' when 'delivery' then
             case when exists (select 1 from load_stops where load_id = s.load_id and seq > s.seq) then 'in_transit' else 'delivered' end end;
  end if;
  insert into load_events (org_id, load_id, kind, body, source, user_id)
  values (s.lorg, s.load_id, 'stop', format('%s %s #%s (%s, %s) — tapped by driver%s%s', case p_which when 'arrived' then 'Arrived at' else 'Left' end,
          s.kind, s.seq, s.city, s.state, case p_source when 'telegram' then ' in Telegram' else '' end,
          case when dist is null then '' when dist <= 1 then ' at the stop (phone location)' else format(' · phone was %s mi from the stop', round(dist, 1)) end),
          p_source, p_user);
  if nxt is not null then
    update loads set dispatch_status = nxt where id = s.load_id and dispatch_status not in ('completed','cancelled');
  end if;
  return coalesce(nxt, p_which);
end $$;

create or replace function app.driver_stop(p_stop bigint, p_which text, p_lat numeric, p_lon numeric) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not app.can('portal.view') or app.person_id() is null then raise exception 'Only drivers can do this'; end if;
  return app.stop_tap(app.org_id(), app.person_id(), app.uid(), p_stop, p_which, p_lat, p_lon, 'driver');
end $$;

create or replace function app.telegram_stop(p_chat bigint, p_stop bigint, p_which text) returns text
language plpgsql security definer set search_path = public as $$
declare l telegram_links := app.telegram_link(p_chat);
begin
  if l.person_id is null then raise exception 'Only drivers can do this'; end if;
  return app.stop_tap(l.org_id, l.person_id, l.user_id, p_stop, p_which, null, null, 'telegram');
end $$;

-- ───────────── papers and messages ─────────────
-- Telegram messages reach dispatch the same way portal ones do. Papers are announced by telegram_doc, once their type is known.
create or replace function app.driver_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare l record;
begin
  if new.source not in ('driver','telegram') then return null; end if;
  select coalesce(ld.load_number, ld.trip_id, '#' || ld.id) ref, t.unit_no into l from loads ld left join trucks t on t.id = ld.truck_id where ld.id = new.load_id;
  if tg_table_name = 'load_events' then
    if new.kind = 'note' then
      perform app.notify(new.org_id, '{dispatch.view}', 'driver_message', 'Driver message · load ' || l.ref, left(new.body, 200),
                         '/dispatch/loads/' || new.load_id, 'info', 'drvmsg:' || new.id);
    end if;
  elsif new.source = 'driver' and new.load_id is not null then
    perform app.notify(new.org_id, '{dispatch.view}', 'driver_message', 'Driver sent ' || replace(new.doc_type, '_', ' ') || ' · load ' || l.ref,
                       coalesce('Truck ' || l.unit_no, ''), '/dispatch/loads/' || new.load_id, 'info', 'drvdoc:' || new.id);
  end if;
  return null;
end $$;

create or replace function app.telegram_message(p_chat bigint, p_load bigint, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare l telegram_links := app.telegram_link(p_chat);
begin
  if l.person_id is null or p_load not in (select app.person_load_ids(l.org_id, l.person_id)) then raise exception 'That load is not one of yours'; end if;
  insert into load_events (org_id, load_id, kind, body, source, user_id) values (l.org_id, p_load, 'note', left(p_text, 2000), 'telegram', l.user_id);
end $$;

-- Save a paper (the file is already on disk) and queue it for the AI reader. Sending the same file again returns the first copy.
create or replace function app.telegram_save_doc(p_chat bigint, p_load bigint, p_file_name text, p_mime text, p_size bigint, p_sha text, p_path text) returns bigint
language plpgsql security definer set search_path = public as $$
declare l telegram_links := app.telegram_link(p_chat); v_id bigint;
begin
  if l.id is null then raise exception 'Not linked'; end if;
  if l.person_id is null and not exists (select 1 from users u join roles r on r.id = u.role_id
       where u.id = l.user_id and (r.is_owner or r.perms && '{documents.edit,documents.create,dispatch.edit}')) then
    raise exception 'Your role can''t add documents';
  end if;
  if p_load is not null and p_load not in (select app.person_load_ids(l.org_id, l.person_id)) then raise exception 'That load is not one of yours'; end if;
  select id into v_id from documents where org_id = l.org_id and sha256 = p_sha and telegram_link_id = l.id and not archived order by id limit 1;
  if v_id is not null then return v_id; end if;
  insert into documents (org_id, category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id, person_id, source, telegram_link_id, created_by)
  values (l.org_id, case when p_load is null and l.person_id is not null then 'driver' else 'load' end, 'other', 'Paper from Telegram', right(p_file_name, 200), p_mime,
          p_size, p_sha, p_path, p_load, l.person_id, 'telegram', l.id, l.user_id)
  returning id into v_id;
  insert into ai_jobs (org_id, kind, priority, payload, created_by) values (l.org_id, 'read_doc', 5, jsonb_build_object('document_id', v_id), null);
  return v_id;
end $$;

-- The driver taps what it is and which load it's for. Only their own paper, for two days.
create or replace function app.telegram_doc(p_chat bigint, p_doc bigint, p_type text, p_load bigint) returns void
language plpgsql security definer set search_path = public as $$
declare l telegram_links := app.telegram_link(p_chat); d documents; v_ref text; v_unit text;
begin
  select * into d from documents where id = p_doc and telegram_link_id = l.id and created_at > now() - interval '2 days' for update;
  if d.id is null then raise exception 'That paper can''t be changed any more'; end if;
  if p_type is not null and p_type not in ('bol','pod','lumper','scale','receipt','other') then raise exception 'bad type'; end if;
  if p_load is not null and p_load not in (select app.person_load_ids(l.org_id, l.person_id)) then raise exception 'That load is not one of yours'; end if;
  update documents set doc_type = coalesce(p_type, doc_type), load_id = coalesce(p_load, load_id), category = case when coalesce(p_load, load_id) is null then category else 'load' end,
         title = case when p_type is null then title else upper(p_type) || ' from Telegram' end
   where id = d.id returning * into d;
  if d.load_id is not null then
    select coalesce(ld.load_number, ld.trip_id, '#' || ld.id), t.unit_no into v_ref, v_unit from loads ld left join trucks t on t.id = ld.truck_id where ld.id = d.load_id;
    perform app.notify(d.org_id, '{dispatch.view}', 'driver_message', 'Driver sent ' || case d.doc_type when 'other' then 'a paper' else d.doc_type end || ' · load ' || v_ref,
                       coalesce('Truck ' || v_unit, ''), '/dispatch/loads/' || d.load_id, 'info', 'drvdoc:' || d.id);
  end if;
end $$;

-- ───────────── messages the bot sends ─────────────
create or replace function app.telegram_fill_outbox() returns int
language plpgsql security definer set search_path = public as $$
declare n int; total int := 0; r record;
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;

  -- Detention watchdog: 15 minutes before the free time ends (2 h by default → after 1 h 45 min). The clock starts at the
  -- appointment when the truck came early. The driver gets a Telegram message, dispatch a notification.
  for r in
    select s.id, s.org_id, s.load_id, s.kind, s.facility, s.city, s.state, coalesce(ld.load_number, ld.trip_id, '#' || ld.id) ref, t.unit_no,
           greatest(s.arrived_at, coalesce(s.appt_start, s.arrived_at)) since, app.setting_num(s.org_id, 'detention_free_hours', 2) free_h
      from load_stops s join loads ld on ld.id = s.load_id left join trucks t on t.id = ld.truck_id
     where s.arrived_at > now() - interval '24 hours' and s.departed_at is null
       and ld.dispatch_status in ('dispatched','in_transit','at_pickup','picked_up','at_delivery')
  loop
    continue when now() < r.since + make_interval(secs => (r.free_h * 3600 - 900)::int);
    insert into telegram_outbox (org_id, link_id, kind, title, data, dedupe_key)
    select r.org_id, l.id, 'detention', 'Detention', jsonb_build_object('stop_id', r.id, 'ref', r.ref, 'facility', r.facility, 'city', r.city, 'state', r.state, 'since', r.since,
           'free_hours', r.free_h), 'det:' || r.id
      from telegram_links l where l.active and l.org_id = r.org_id and l.person_id is not null and r.load_id in (select app.person_load_ids(l.org_id, l.person_id))
    on conflict do nothing;
    get diagnostics n = row_count; total := total + n;
    if now() < r.since + make_interval(secs => (r.free_h * 3600)::int) then
      perform app.notify(r.org_id, '{dispatch.view}', 'detention', format('%s: free time ends in 15 min at %s, %s', coalesce('Truck ' || r.unit_no, 'Load ' || r.ref), r.city, r.state),
        'Load ' || r.ref || ' · tell the broker now, before detention starts', '/dispatch/loads/' || r.load_id, 'warn', 'detsoon:' || r.id);
    end if;
  end loop;

  -- New load for the driver (also for drivers who have no app login)
  insert into telegram_outbox (org_id, link_id, kind, title, data, dedupe_key)
  select ld.org_id, l.id, 'load_assigned', 'New load', jsonb_build_object('load_id', ld.id), 'load:' || ld.id
    from telegram_links l join loads ld on ld.org_id = l.org_id and ld.person_id = l.person_id
   where l.active and ld.dispatch_status in ('assigned','dispatched') and coalesce(ld.updated_at, ld.created_at) > greatest(l.linked_at, now() - interval '1 day')
  on conflict do nothing;
  get diagnostics n = row_count; total := total + n;

  -- Office: urgent items from their own notification center. Anything about money or suspected fraud goes only to owners and
  -- people with finance access, whatever else their role allows. 45 s of patience lets a paper get its type first.
  insert into telegram_outbox (org_id, link_id, kind, title, body, dedupe_key)
  select nt.org_id, l.id, nt.kind, nt.title, nt.body, 'n:' || nt.id
    from telegram_links l join users u on u.id = l.user_id and u.active join roles ro on ro.id = u.role_id
    join notifications nt on nt.user_id = l.user_id and nt.org_id = l.org_id
   where l.active and nt.read_at is null and nt.created_at > greatest(l.linked_at, now() - interval '2 hours') and nt.created_at < now() - interval '45 seconds'
     and case when nt.kind in ('late_risk','detention','gps_silent','driver_message') then nt.severity <> 'info' or nt.kind = 'driver_message'
              when nt.kind in ('expiring','maintenance_due') then nt.severity = 'high'
              when nt.kind in ('load_assigned','stop_update','pod_missing') then false
              else nt.severity in ('warn','high') and (ro.is_owner or ro.perms && '{finance.view}') end
  on conflict do nothing;
  get diagnostics n = row_count;
  return total + n;
end $$;

-- Hand out messages to send. Two hours later they're no longer useful, so they're dropped.
create or replace function app.telegram_take(p_limit int default 20)
returns table (id bigint, chat_id bigint, language text, kind text, title text, body text, data jsonb)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  delete from telegram_outbox where created_at < now() - interval '30 days';
  return query
    with t as (select o.id from telegram_outbox o join telegram_links l on l.id = o.link_id and l.active
                where o.sent_at is null and o.attempts < 5 and o.created_at > now() - interval '2 hours'
                  and (o.claimed_at is null or o.claimed_at < now() - interval '2 minutes')
                order by o.created_at, o.id limit p_limit for update of o skip locked)
    update telegram_outbox o set claimed_at = now(), attempts = o.attempts + 1
      from t, telegram_links l where o.id = t.id and l.id = o.link_id
    returning o.id, l.chat_id, l.language, o.kind, o.title, o.body, o.data;
end $$;

create or replace function app.telegram_sent(p_id bigint, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  update telegram_outbox set sent_at = case when p_error is null then now() end, error = left(p_error, 300) where id = p_id;
end $$;

-- Portal "New load" notification: a load saved as assigned right away has no updated_at yet, so its driver was never told
do $$
declare src text := pg_get_functiondef('app.make_notifications()'::regprocedure); fixed text;
begin
  fixed := replace(src, 'l.updated_at > now() - interval ''2 days''', 'coalesce(l.updated_at, l.created_at) > now() - interval ''2 days''');
  if fixed = src then raise exception 'make_notifications() is not what this migration expects'; end if;
  execute fixed;
end $$;

-- Functions are callable by nobody until granted
revoke execute on all functions in schema app from public;
grant execute on function app.telegram_me(bigint), app.telegram_set_language(bigint, text), app.telegram_unlink(bigint), app.unlink_telegram(bigint),
  app.telegram_stop(bigint, bigint, text), app.telegram_message(bigint, bigint, text), app.telegram_save_doc(bigint, bigint, text, text, bigint, text, text),
  app.telegram_doc(bigint, bigint, text, bigint), app.telegram_fill_outbox(), app.telegram_take(int), app.telegram_sent(bigint, text) to abn_app;
-- app.telegram_link, app.person_load_ids and app.stop_tap stay internal
