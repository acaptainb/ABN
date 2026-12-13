-- Telegram: ask the driver for the signed POD when a load is delivered and no paper has come. 45 minutes after delivery, and once more the
-- next day; only between 7:00 and 21:00 company time. Turned off with the setting pod_reminders = 0.
create or replace function app.telegram_pod_reminders() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  insert into telegram_outbox (org_id, link_id, kind, title, data, dedupe_key)
  select ld.org_id, l.id, 'pod_needed', 'POD needed', jsonb_build_object('load_id', ld.id, 'ref', coalesce(ld.load_number, ld.trip_id, '#' || ld.id), 'again', x.again),
         'pod:' || ld.id || case when x.again then ':2' else '' end
    from loads ld
    cross join lateral (select now() > ld.delivered_at + interval '18 hours' again) x
    cross join lateral (select extract(hour from now() at time zone coalesce((select s.value #>> '{}' from settings s where s.org_id = ld.org_id and s.key = 'timezone'), 'America/Chicago')) h) t
    join telegram_links l on l.org_id = ld.org_id and l.active and l.person_id is not null
   where ld.dispatch_status in ('delivered','completed') and ld.void_key = 0 and ld.source <> 'relay'
     and ld.delivered_at between now() - interval '3 days' and now() - interval '45 minutes'
     and ld.delivered_at > l.linked_at - interval '1 day'
     and t.h between 7 and 20 and app.setting_num(ld.org_id, 'pod_reminders', 1) <> 0
     and ld.id in (select app.person_load_ids(l.org_id, l.person_id))
     and not exists (select 1 from documents d where d.load_id = ld.id and d.doc_type in ('pod','bol') and not d.archived)
     -- the second one only after the first, never both on the same morning
     and (not x.again or not exists (select 1 from telegram_outbox o where o.link_id = l.id and o.dedupe_key = 'pod:' || ld.id and o.created_at > now() - interval '12 hours'))
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on all functions in schema app from public;
grant execute on function app.telegram_pod_reminders() to abn_app;
