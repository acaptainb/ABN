-- Per-device session registry + single/other-device revocation + export/document download audit logging.
set client_min_messages = warning;

create table user_sessions (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs on delete cascade,
  user_id      bigint not null references users on delete cascade,
  token_jti    text not null unique,
  user_agent   text,
  ip           text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz
);
create index user_sessions_user on user_sessions (user_id, revoked_at, last_seen_at desc);

alter table user_sessions enable row level security;
alter table user_sessions force row level security;
create policy user_sessions_own on user_sessions for select
  using (org_id = (select app.org_id()) and (user_id = (select app.uid()) or app.can('employees.manage')));
grant select on user_sessions to abn_app;
grant usage on sequence user_sessions_id_seq to abn_app;

create or replace function app.create_session(p_uid bigint, p_jti text, p_ua text, p_ip text, p_expires_at timestamptz) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_org bigint; v_id bigint;
begin
  if p_jti is null or btrim(p_jti) = '' then raise exception 'session id required'; end if;
  select org_id into v_org from users where id = p_uid and active;
  if v_org is null then return null; end if;
  insert into user_sessions (org_id, user_id, token_jti, user_agent, ip, expires_at)
  values (v_org, p_uid, p_jti, left(nullif(btrim(p_ua), ''), 240), left(nullif(btrim(p_ip), ''), 80), p_expires_at)
  returning id into v_id;
  delete from user_sessions where user_id = p_uid and expires_at < now() - interval '60 days';
  return v_id;
end $$;

create or replace function app.check_session(p_uid bigint, p_jti text) returns boolean
language plpgsql security definer set search_path = public as $$
declare s record;
begin
  if p_jti is null or p_jti = '' then return true; end if;
  select id, last_seen_at, expires_at, revoked_at into s
    from user_sessions
   where user_id = p_uid and token_jti = p_jti;
  if s.id is null or s.revoked_at is not null or s.expires_at <= now() then
    return false;
  end if;
  if s.last_seen_at < now() - interval '5 minutes' then
    update user_sessions set last_seen_at = now() where id = s.id;
  end if;
  return true;
end $$;

create or replace function app.revoke_session(p_session_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if app.uid() is null then raise exception 'Sign in first'; end if;
  update user_sessions
     set revoked_at = coalesce(revoked_at, now())
   where id = p_session_id
     and org_id = app.org_id()
     and (user_id = app.uid() or app.can('employees.manage'));
end $$;

create or replace function app.revoke_other_sessions(p_keep_jti text) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if app.uid() is null then raise exception 'Sign in first'; end if;
  update user_sessions
     set revoked_at = now()
   where user_id = app.uid()
     and revoked_at is null
     and (p_keep_jti is null or token_jti <> p_keep_jti);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function app.revoke_session_jti(p_uid bigint, p_jti text) returns void
language sql security definer set search_path = public as $$
  update user_sessions set revoked_at = coalesce(revoked_at, now())
   where user_id = p_uid and token_jti = p_jti;
$$;

create or replace function app.log_export(p_action text, p_row_id bigint, p_detail jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if app.uid() is null then raise exception 'Sign in first'; end if;
  insert into audit_log (org_id, user_id, table_name, row_id, action, after)
  values (
    app.org_id(),
    app.uid(),
    'exports',
    p_row_id,
    left(coalesce(nullif(btrim(p_action), ''), 'export'), 60),
    coalesce(p_detail, '{}'::jsonb)
  );
end $$;

revoke execute on all functions in schema app from public;
grant execute on function
  app.create_session(bigint, text, text, text, timestamptz),
  app.check_session(bigint, text),
  app.revoke_session(bigint),
  app.revoke_other_sessions(text),
  app.revoke_session_jti(bigint, text),
  app.log_export(text, bigint, jsonb)
to abn_app;
