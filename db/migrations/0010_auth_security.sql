-- Sign-in security: invite and reset links, two-step login (authenticator app), attempt limits.
set client_min_messages = warning;

alter table users add column totp_secret text;             -- base32; set during setup, active once enabled
alter table users add column totp_enabled boolean not null default false;
alter table users alter column password_hash drop not null;

-- One-time links. Only a hash of the token is stored; the link is shown once to the admin.
create table auth_tokens (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  user_id    bigint not null references users,
  kind       text not null check (kind in ('invite','reset')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_by bigint references users default app.uid(),
  created_at timestamptz not null default now()
);
alter table auth_tokens enable row level security;
alter table auth_tokens force row level security;
create policy auth_tokens_admin on auth_tokens for all
  using (org_id = (select app.org_id()) and app.can('employees.edit', 'employees.manage'))
  with check (org_id = (select app.org_id()) and app.can('employees.edit', 'employees.manage'));
grant select, insert, update on auth_tokens to abn_app;

-- Sign-in attempts (no user session yet, so only security-definer functions touch it)
create table login_attempts (
  id    bigint generated always as identity primary key,
  email text not null,
  ip    text,
  ok    boolean not null,
  ts    timestamptz not null default now()
);
create index login_attempts_recent on login_attempts (email, ts desc);
create index login_attempts_ip on login_attempts (ip, ts desc);
alter table login_attempts enable row level security;
alter table login_attempts force row level security;

-- Blocked after 5 failed tries for an email in 15 minutes, or 20 from one address
create or replace function app.login_blocked(p_email text, p_ip text) returns boolean
language sql stable security definer set search_path = public as $$
  select (select count(*) from login_attempts where lower(email) = lower(p_email) and not ok and ts > now() - interval '15 minutes') >= 5
      or (select count(*) from login_attempts where ip = p_ip and not ok and ts > now() - interval '15 minutes') >= 20
$$;
create or replace function app.record_login(p_email text, p_ip text, p_ok boolean) returns void
language sql security definer set search_path = public as $$
  insert into login_attempts (email, ip, ok) values (lower(p_email), p_ip, p_ok);
  delete from login_attempts where ts < now() - interval '30 days';
$$;

-- Sign-in lookup now says whether a second step is needed
drop function app.find_login(text);
create function app.find_login(p_email text)
returns table (id bigint, name text, password_hash text, active boolean, org_active boolean, totp_enabled boolean, totp_secret text)
language sql stable security definer set search_path = public as $$
  select u.id, u.name, u.password_hash, u.active, o.active, u.totp_enabled, u.totp_secret
    from users u join orgs o on o.id = u.org_id where lower(u.email) = lower(p_email)
$$;

-- Token lookup / use (link pages run before sign-in)
create or replace function app.token_info(p_hash text)
returns table (user_id bigint, kind text, name text, email text, org_name text, valid boolean)
language sql stable security definer set search_path = public as $$
  select t.user_id, t.kind, u.name, u.email, o.name, (t.used_at is null and t.expires_at > now() and u.active)
    from auth_tokens t join users u on u.id = t.user_id join orgs o on o.id = u.org_id
   where t.token_hash = p_hash
$$;
create or replace function app.use_token(p_hash text, p_password_hash text) returns bigint
language plpgsql security definer set search_path = public as $$
declare t auth_tokens;
begin
  select * into t from auth_tokens where token_hash = p_hash for update;
  if t.id is null or t.used_at is not null or t.expires_at < now() then raise exception 'This link is no longer valid'; end if;
  update auth_tokens set used_at = now() where id = t.id;
  -- a used link invalidates the user's other open links of any kind
  update auth_tokens set used_at = now() where user_id = t.user_id and used_at is null;
  update users set password_hash = p_password_hash, sessions_revoked_at = now() where id = t.user_id;
  return t.user_id;
end $$;

-- Your own two-step settings (users can't otherwise update their own row)
create or replace function app.set_my_totp(p_secret text, p_enabled boolean) returns void
language sql security definer set search_path = public as $$
  update users set totp_secret = p_secret, totp_enabled = p_enabled where id = app.uid()
$$;
create or replace function app.my_totp() returns table (totp_secret text, totp_enabled boolean)
language sql stable security definer set search_path = public as $$
  select totp_secret, totp_enabled from users where id = app.uid()
$$;
create or replace function app.change_my_password(p_hash text) returns void
language sql security definer set search_path = public as $$
  update users set password_hash = p_hash where id = app.uid()
$$;

-- The audit log must never contain secrets
create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare b jsonb; a jsonb;
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'password_hash' - 'totp_secret' - 'token_hash' end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'password_hash' - 'totp_secret' - 'token_hash' end;
  if tg_op = 'UPDATE' and b = a then return new; end if;
  insert into audit_log (org_id, user_id, table_name, row_id, action, before, after)
  values (coalesce((a->>'org_id')::bigint, (b->>'org_id')::bigint, app.org_id()), app.uid(), tg_table_name,
          coalesce((a->>'id')::bigint, (b->>'id')::bigint), lower(tg_op), b, a);
  return coalesce(new, old);
end $$;
create trigger auth_tokens_audit after insert or update on auth_tokens for each row execute function app.audit();

grant execute on all functions in schema app to abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;
