-- Notifications by email, off until a person turns a kind on for themselves.
--   app:     select app.set_email_pref('late_risk', true)        own account only; goes to their own sign-in address
--            select kind, in_app, email_since is not null as email from notification_prefs
--   worker:  app.email_take() → what to send now · app.email_failed(ids) → try again later   (ingest/alert_mail.py)
-- Sent from the company's own mailbox (Admin → Email). Urgent ones and reports go at once, the rest at most every 15 minutes, together.
alter table notification_prefs add column email_since timestamptz;       -- null = off; only newer notifications are sent
alter table notifications add column emailed_at timestamptz;

create or replace function app.set_email_pref(p_kind text, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if app.org_id() is null then raise exception 'Sign in first'; end if;
  if length(coalesce(p_kind, '')) not between 1 and 40 then raise exception 'Unknown notification kind'; end if;
  insert into notification_prefs (org_id, user_id, kind, in_app, email_since) values (app.org_id(), app.uid(), p_kind, true, case when p_on then now() end)
  on conflict (user_id, kind) do update
     set email_since = case when p_on then coalesce(notification_prefs.email_since, now()) end,
         in_app = notification_prefs.in_app or p_on;                      -- an email is a copy of the in-app notification
end $$;

create or replace function app.email_take() returns table (id bigint, user_id bigint, email text, name text, kind text, title text, body text, link text, severity text, dedupe_key text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' or app.org_id() is null then raise exception 'Only the worker can do this'; end if;
  return query
    with waiting as (
      select n.id, n.user_id, (n.severity = 'high' or n.kind = 'report') as now_please
        from notifications n join notification_prefs p on p.user_id = n.user_id and p.kind = n.kind and p.in_app and p.email_since is not null
        join users u on u.id = n.user_id and u.active and u.org_id = n.org_id
       where n.org_id = app.org_id() and n.created_at >= p.email_since and n.created_at > now() - interval '24 hours'
         and n.created_at < now() - interval '45 seconds'                 -- a notice often gets its final text right after it appears
         and (n.emailed_at is null or n.emailed_at < n.created_at) and n.read_at is null
    ), who as (
      select w.user_id from waiting w group by w.user_id
      having bool_or(w.now_please) or not exists (select 1 from notifications x where x.user_id = w.user_id and x.emailed_at > now() - interval '15 minutes')
    ), taken as (
      -- marked before sending: after a crash one email may be missing (it is still in the app), but nobody gets it twice
      update notifications n set emailed_at = now() from waiting w join who on who.user_id = w.user_id where n.id = w.id returning n.*
    )
    select t.id, t.user_id, u.email, u.name, t.kind, t.title, t.body, t.link, t.severity, t.dedupe_key from taken t join users u on u.id = t.user_id
     order by t.user_id, array_position('{high,warn,info}'::text[], t.severity), t.created_at;
end $$;

create or replace function app.email_failed(p_ids bigint[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  update notifications set emailed_at = null where id = any(p_ids) and org_id = app.org_id();
end $$;

revoke update on notification_prefs from abn_app;
grant update (in_app) on notification_prefs to abn_app;                   -- email only through the function above
revoke insert on notification_prefs from abn_app;
grant insert (org_id, user_id, kind, in_app) on notification_prefs to abn_app;
revoke execute on all functions in schema app from public;
grant execute on function app.set_email_pref(text, boolean), app.email_take(), app.email_failed(bigint[]) to abn_app;
