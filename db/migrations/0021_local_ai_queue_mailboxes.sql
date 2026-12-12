-- Rev 2 (owner decision): AI is 100% local. One GPU, one model → one queue.
--   ai_jobs   : batch AI work (read a document, read an email) done by the worker one at a time;
--               interactive ABN AI chats register here too so batch work waits while someone is asking.
--   mailboxes : Gmail accounts per company (app password never readable by the web app or ABN AI)
--               + IMAP UIDVALIDITY / last UID so already-seen mail is never downloaded again.
set client_min_messages = warning;

create table ai_jobs (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  kind        text not null check (kind in ('chat','read_doc','read_email')),
  priority    int not null default 5,          -- 0 = a person is waiting; 5 = background
  status      text not null default 'queued' check (status in ('queued','running','done','error','cancelled')),
  payload     jsonb not null default '{}',
  result      jsonb,
  error       text,
  attempts    int not null default 0,
  created_by  bigint references users default app.uid(),
  created_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz
);
create index ai_jobs_queue on ai_jobs (priority, created_at) where status = 'queued';
create index ai_jobs_running on ai_jobs (kind, started_at) where status = 'running';
select app.secure('ai_jobs', '{ai.view,dispatch.view,finance.view,documents.view}', '{ai.view,dispatch.edit,finance.edit,documents.edit}');
grant select, insert, update on ai_jobs to abn_app;
create trigger ai_jobs_same_org before insert or update on ai_jobs for each row execute function app.check_org_refs();
create trigger ai_jobs_live after insert or update on ai_jobs for each row execute function app.live_notify('inbox');
create trigger email_messages_live after insert or update on email_messages for each row execute function app.live_notify('inbox');

-- Worker: take the next background job unless someone is chatting with ABN AI right now.
create or replace function app.next_ai_job() returns ai_jobs
language plpgsql security definer set search_path = public as $$
declare j ai_jobs;
begin
  update ai_jobs set status = 'error', error = 'Stopped (took too long)', finished_at = now()
   where status = 'running' and kind <> 'chat' and started_at < now() - interval '20 minutes';
  update ai_jobs set status = 'done', finished_at = now() where status = 'running' and kind = 'chat' and started_at < now() - interval '5 minutes';
  if exists (select 1 from ai_jobs where status = 'running' and kind = 'chat') then return null; end if;
  select * into j from ai_jobs where status = 'queued' order by priority, created_at limit 1 for update skip locked;
  if j.id is null then return null; end if;
  update ai_jobs set status = 'running', started_at = now(), attempts = attempts + 1 where id = j.id returning * into j;
  return j;
end $$;

create or replace function app.finish_ai_job(p_id bigint, p_ok boolean, p_result jsonb, p_error text) returns void
language sql security definer set search_path = public as $$
  update ai_jobs set status = case when p_ok then 'done' else 'error' end, result = p_result, error = left(p_error, 500), finished_at = now()
   where id = p_id
$$;

-- ───────────── mailboxes ─────────────
create table mailboxes (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  address       text not null,
  app_password  text not null,
  imap_host     text not null default 'imap.gmail.com',
  active        boolean not null default true,
  uidvalidity   bigint,
  last_uid      bigint not null default 0,
  last_checked_at timestamptz,
  last_error    text,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, address)
);
select app.secure('mailboxes', '{settings.view,settings.edit,settings.manage}', '{settings.edit,settings.manage}');
-- the web app may set the password but never read it back
grant select (id, org_id, address, imap_host, active, uidvalidity, last_uid, last_checked_at, last_error, created_at, updated_at) on mailboxes to abn_app;
grant insert, update, delete on mailboxes to abn_app;
create trigger mailboxes_touch before insert or update on mailboxes for each row execute function app.touch();
-- audit log: same as everywhere, plus the mailbox app password is never copied into it
create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare b jsonb; a jsonb;
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'password_hash' - 'totp_secret' - 'token_hash' - 'app_password' end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'password_hash' - 'totp_secret' - 'token_hash' - 'app_password' end;
  if tg_op = 'UPDATE' and b = a then return new; end if;
  insert into audit_log (org_id, user_id, table_name, row_id, action, before, after)
  values (coalesce((a->>'org_id')::bigint, (b->>'org_id')::bigint, app.org_id()), app.uid(), tg_table_name,
          coalesce((a->>'id')::bigint, (b->>'id')::bigint), lower(tg_op), b, a);
  return coalesce(new, old);
end $$;
create trigger mailboxes_audit after insert or update or delete on mailboxes for each row execute function app.audit();

-- The worker (running as the company's owner automation user) reads the password through this.
create or replace function app.mailbox_secret(p_id bigint) returns text
language sql stable security definer set search_path = public as $$
  select m.app_password from mailboxes m
   where m.id = p_id and m.org_id = app.org_id() and app.can('settings.manage')
     and coalesce(current_setting('app.worker', true), '') = '1'
$$;

-- More precise email states: waiting for the AI is visible as 'queued'
alter table email_messages drop constraint email_messages_status_check;
alter table email_messages add constraint email_messages_status_check check (status in ('new','queued','read','ignored','error'));

grant execute on all functions in schema app to abn_app;
revoke execute on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;
