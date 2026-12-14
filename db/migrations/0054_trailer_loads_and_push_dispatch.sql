-- Trailer assignment on loads + Web Push notification dispatch queue (Phase 4 §11.6).
set client_min_messages = warning;

alter table loads
  add column if not exists trailer_id bigint references trailers;
create index if not exists loads_trailer on loads (trailer_id) where trailer_id is not null;

alter table notifications
  add column if not exists push_sent_at timestamptz;

-- Avoid pushing pre-existing historical notifications on first dispatcher run.
update notifications
   set push_sent_at = coalesce(read_at, created_at)
 where push_sent_at is null
   and created_at < now() - interval '1 hour';

create index if not exists notifications_push_pending
  on notifications (org_id, created_at)
  where read_at is null and push_sent_at is null;

-- Reset push_sent_at when app.notify updates an existing row's content.
create or replace function app.notifications_reset_push() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.title is distinct from old.title or new.body is distinct from old.body)
     and new.push_sent_at is not distinct from old.push_sent_at then
    new.push_sent_at := null;
  end if;
  return new;
end $$;
drop trigger if exists notifications_reset_push on notifications;
create trigger notifications_reset_push
  before update on notifications
  for each row execute function app.notifications_reset_push();

create or replace function app.pending_push_deliveries(p_limit int default 100)
returns table (
  notification_id bigint,
  org_id bigint,
  user_id bigint,
  kind text,
  title text,
  body text,
  link text,
  severity text,
  sub_id bigint,
  endpoint text,
  p256dh text,
  auth text
)
language plpgsql security definer set search_path = public as $$
declare
  lim int := greatest(1, least(coalesce(p_limit, 100), 500));
begin
  if current_setting('app.worker', true) is distinct from '1' then
    raise exception 'worker only';
  end if;
  return query
  select n.id, n.org_id, n.user_id, n.kind, n.title, n.body, n.link, n.severity,
         ps.id, ps.endpoint, ps.p256dh, ps.auth
    from notifications n
    join users u on u.id = n.user_id and u.org_id = n.org_id and u.active
    join notification_prefs np on np.user_id = n.user_id and np.kind = n.kind and np.push = true
    join push_subscriptions ps on ps.user_id = n.user_id and ps.org_id = n.org_id and ps.active = true
   where n.read_at is null
     and n.push_sent_at is null
     and n.created_at > now() - interval '24 hours'
   order by n.created_at asc, n.id asc, ps.id asc
   limit lim;
end $$;

create or replace function app.mark_push_sent(p_notif_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('app.worker', true) is distinct from '1' then
    raise exception 'worker only';
  end if;
  update notifications set push_sent_at = now() where id = p_notif_id;
end $$;

create or replace function app.mark_push_sub_result(
  p_sub_id bigint,
  p_ok boolean,
  p_gone boolean default false,
  p_error text default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('app.worker', true) is distinct from '1' then
    raise exception 'worker only';
  end if;
  if p_ok then
    update push_subscriptions
       set last_sent_at = now(), last_error = null, updated_at = now()
     where id = p_sub_id;
  elsif p_gone then
    update push_subscriptions
       set active = false, last_error = left(coalesce(p_error, 'subscription expired'), 500), updated_at = now()
     where id = p_sub_id;
  else
    update push_subscriptions
       set last_error = left(coalesce(p_error, 'send failed'), 500), updated_at = now()
     where id = p_sub_id;
  end if;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.pending_push_deliveries(int) to abn_app;
grant execute on function app.mark_push_sent(bigint) to abn_app;
grant execute on function app.mark_push_sub_result(bigint, boolean, boolean, text) to abn_app;
grant insert (push), update (push) on notification_prefs to abn_app;
