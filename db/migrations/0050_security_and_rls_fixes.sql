-- Security and RLS fixes:
--   1. Prevent users with employees.edit (without employees.manage) from creating/modifying owner or role-admin users or issuing their reset tokens.
--   2. Prevent portal.view drivers from reading broker rate confirmations, load confirmations, or invoices (and their RAG chunks) via documents_portal.
set client_min_messages = warning;

drop policy if exists users_write on users;
create policy users_write on users for all
  using (
    org_id = (select app.org_id())
    and (
      app.can('employees.manage')
      or (
        app.can('employees.edit')
        and not exists (
          select 1 from roles r
           where r.id = users.role_id
             and (r.is_owner or 'employees.manage' = any(r.perms))
        )
      )
    )
  )
  with check (
    org_id = (select app.org_id())
    and (
      app.can('employees.manage')
      or (
        app.can('employees.edit')
        and not exists (
          select 1 from roles r
           where r.id = users.role_id
             and (r.is_owner or 'employees.manage' = any(r.perms))
        )
      )
    )
  );

drop policy if exists auth_tokens_admin on auth_tokens;
create policy auth_tokens_admin on auth_tokens for all
  using (
    org_id = (select app.org_id())
    and (
      app.can('employees.manage')
      or (
        app.can('employees.edit')
        and not exists (
          select 1 from users u join roles r on r.id = u.role_id
           where u.id = auth_tokens.user_id
             and (r.is_owner or 'employees.manage' = any(r.perms))
        )
      )
    )
  )
  with check (
    org_id = (select app.org_id())
    and (
      app.can('employees.manage')
      or (
        app.can('employees.edit')
        and not exists (
          select 1 from users u join roles r on r.id = u.role_id
           where u.id = auth_tokens.user_id
             and (r.is_owner or 'employees.manage' = any(r.perms))
        )
      )
    )
  );

drop policy if exists documents_portal on documents;
create policy documents_portal on documents for select
  using (
    (select app.can('portal.view'))
    and not archived
    and (
      (
        load_id in (select app.my_load_ids())
        and category <> 'financial'
        and coalesce(doc_type, 'other') not in ('rate_con', 'load_confirmation', 'invoice', 'payment', 'settlement', 'financial_report', 'accounting_report')
      )
      or (person_id = (select app.person_id()) and category = 'driver')
    )
  );

revoke execute on all functions in schema app from public;
