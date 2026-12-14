-- Repairs to 0052–0055, found in review.
--   1. outbound_emails held password-reset links that anyone with dispatch.view could read, which is enough to take over the owner's account.
--      Now nobody reads a stored email text back; it is erased after sending; and ABN itself only writes to the company's own people
--      (customers and brokers get a Gmail draft that a person sends).
--   2. Sending moved to the Python worker (ingest/alert_mail.py), which runs on every computer. One email is never sent twice.
--   3. Phone alerts: an hour-old alert is no longer worth waking a phone for.
--   4. The public website forms: a limit per company, whatever address they come from.
--   5. A trailer on a load must belong to the same company.
--   6. /api/health can tell whether the worker is alive.
set client_min_messages = warning;

-- ───────────── 1. outbound_emails ─────────────
drop policy outbound_emails_read on outbound_emails;
drop policy outbound_emails_insert on outbound_emails;
drop policy outbound_emails_update on outbound_emails;
drop policy outbound_emails_delete on outbound_emails;
create policy outbound_emails_read on outbound_emails for select using (org_id = (select app.org_id()) and case when kind in ('invite','reset')
  then (select app.can('employees.manage','employees.edit','settings.manage','settings.edit')) else (select app.can('settings.view','settings.edit','dispatch.edit')) end);
create policy outbound_emails_insert on outbound_emails for insert with check (org_id = (select app.org_id()) and status = 'queued' and case when kind in ('invite','reset')
  then (select app.can('employees.manage','employees.edit')) else (select app.can('dispatch.edit','settings.edit','settings.manage')) end);
create policy outbound_emails_update on outbound_emails for update using (org_id = (select app.org_id()) and (select app.can('settings.edit','settings.manage'))) with check (org_id = (select app.org_id()));
revoke all on outbound_emails from abn_app;
grant select (id, org_id, recipient, kind, subject, status, attempts, sent_at, last_error, created_at, created_by) on outbound_emails to abn_app;      -- not body_text, not link_url
grant insert (recipient, kind, subject, body_text, link_url) on outbound_emails to abn_app;
grant update (status) on outbound_emails to abn_app;

alter table outbound_emails add column claimed_at timestamptz;
update outbound_emails set body_text = '', link_url = null where status in ('sent','cancelled');

create or replace function app.outbound_email_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.recipient := lower(trim(new.recipient));
  if new.recipient !~ '^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$' then raise exception 'That isn''t one email address'; end if;
  if not exists (select 1 from users where org_id = new.org_id and active and lower(email) = new.recipient)
     and not exists (select 1 from people where org_id = new.org_id and active and lower(trim(email)) = new.recipient) then
    raise exception 'ABN only sends email by itself to your own people. For a customer, save a Gmail draft.';
  end if;
  new.subject := left(regexp_replace(new.subject, '\s+', ' ', 'g'), 200);
  return new;
end $$;
-- a person presses Retry. Not security definer: current_user must be the caller (the worker's functions run as the database owner)
create or replace function app.outbound_email_retry() returns trigger language plpgsql as $$
begin
  if current_user = 'abn_app' and new.status is distinct from old.status and (old.status <> 'failed' or new.status <> 'queued') then
    raise exception 'Only an email that failed can be tried again';
  end if;
  return new;
end $$;
create trigger outbound_emails_rules before insert on outbound_emails for each row execute function app.outbound_email_rules();
create trigger outbound_emails_retry before update on outbound_emails for each row execute function app.outbound_email_retry();

-- ───────────── 2. the worker sends (as the company's owner, one company at a time) ─────────────
drop function app.claim_outbound_emails(int);
drop function app.mark_outbound_email(bigint, boolean, text);
create or replace function app.outbound_take() returns table (id bigint, recipient text, subject text, body_text text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' or app.org_id() is null then raise exception 'Only the worker can do this'; end if;
  -- stopped in the middle: it may have gone out, so a person decides
  update outbound_emails o set status = 'failed', last_error = 'Interrupted while sending. It may have arrived: ask before trying again.' where o.org_id = app.org_id() and o.status = 'sending' and o.claimed_at < now() - interval '10 minutes';
  -- too old to be useful, and a reset link has ended anyway
  update outbound_emails o set status = 'cancelled', body_text = '', link_url = null, last_error = 'Waited longer than a day' where o.org_id = app.org_id() and o.status in ('queued','failed') and o.created_at < now() - interval '24 hours';
  return query update outbound_emails o set status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    where o.id in (select x.id from outbound_emails x where x.org_id = app.org_id() and x.status = 'queued' order by x.id limit 20 for update skip locked)
    returning o.id, o.recipient, o.subject, o.body_text;
end $$;
-- p_error null = sent. p_again = the mailbox was unreachable, nothing was sent: back in the queue.
create or replace function app.outbound_done(p_ids bigint[], p_error text default null, p_again boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' or app.org_id() is null then raise exception 'Only the worker can do this'; end if;
  update outbound_emails o set status = case when p_error is null then 'sent' when p_again and o.attempts < 5 then 'queued' else 'failed' end, last_error = left(p_error, 300),
         sent_at = case when p_error is null then now() end, body_text = case when p_error is null then '' else o.body_text end, link_url = case when p_error is null then null else o.link_url end
   where o.id = any(p_ids) and o.org_id = app.org_id() and o.status = 'sending';
end $$;

-- ───────────── 3. phone alerts ─────────────
do $$
declare src text := pg_get_functiondef('app.pending_push_deliveries(integer)'::regprocedure); s text;
begin
  s := replace(src, 'n.created_at > now() - interval ''24 hours''', 'n.created_at > now() - interval ''1 hour''');
  if s = src then raise exception 'pending_push_deliveries() is not what this migration expects'; end if;
  execute s;
end $$;
-- Only real push services: the server sends a request to this address, so it must never be one inside our own network.
create or replace function app.is_push_service(p_url text) returns boolean language sql immutable as $$
  select p_url ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/'
$$;
update push_subscriptions set active = false where not app.is_push_service(endpoint);
alter table push_subscriptions add constraint push_subscriptions_service check (not active or app.is_push_service(endpoint));

-- ───────────── 4. public forms ─────────────
create or replace function app.site_form_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  execute format('select count(*) from %I where org_id = $1 and created_at > now() - interval ''1 hour''', tg_table_name) into n using new.org_id;
  if n >= 30 then raise exception 'Too many messages right now. Please call us.'; end if;
  return new;
end $$;
create trigger website_inquiries_limit before insert on website_inquiries for each row execute function app.site_form_limit();
create trigger driver_applications_limit before insert on driver_applications for each row execute function app.site_form_limit();
create trigger website_inquiries_audit after update or delete on website_inquiries for each row execute function app.audit();
create trigger driver_applications_audit after update or delete on driver_applications for each row execute function app.audit();

-- ───────────── 5. trailer ─────────────
create trigger loads_trailer_same_org before insert or update of trailer_id on loads for each row execute function app.check_org_refs('trailer_id:trailers');

-- ───────────── 6. health ─────────────
create or replace function app.worker_state() returns text language sql stable security definer set search_path = public as $$
  select case when max(beat_at) is null then 'never' when max(beat_at) > now() - interval '5 minutes' then 'ok' else 'stopped' end from worker_heartbeats where worker = 'worker'
$$;

revoke execute on all functions in schema app from public;
grant execute on function app.outbound_take(), app.outbound_done(bigint[], text, boolean), app.is_push_service(text), app.worker_state() to abn_app;
