-- Background jobs (email reader, text extraction) run as the company's first active owner,
-- so everything they write is attributed and permission-checked like any other change.
create or replace function app.automation_users()
returns table (org_id bigint, user_id bigint)
language sql stable security definer set search_path = public as $$
  select distinct on (u.org_id) u.org_id, u.id
    from users u join roles r on r.id = u.role_id join orgs o on o.id = u.org_id
   where u.active and r.is_owner and o.active
   order by u.org_id, u.id
$$;
grant execute on function app.automation_users() to abn_app;
