-- Trailer compliance fields + outbound email queue for invite/reset links & alerts (Phase 1 #2, Phase 4 §11.6).
set client_min_messages = warning;

alter table trailers
  add column if not exists vin text,
  add column if not exists license_plate text,
  add column if not exists plate_state text,
  add column if not exists make text,
  add column if not exists model_year int,
  add column if not exists registration_expires date,
  add column if not exists inspection_expires date,
  add column if not exists reefer_hours numeric(10,1),
  add column if not exists status text not null default 'available'
    check (status in ('available','maintenance','out_of_service','inactive'));

create or replace view expirations with (security_invoker = true) as
select 'truck'::text kind, t.id ref_id, t.unit_no label, 'Registration' item, t.registration_expires expires_on from trucks t where t.active and t.registration_expires is not null
union all select 'truck', t.id, t.unit_no, 'Insurance', t.insurance_expires from trucks t where t.active and t.insurance_expires is not null
union all select 'truck', t.id, t.unit_no, 'Annual inspection', t.inspection_expires from trucks t where t.active and t.inspection_expires is not null
union all select 'trailer', tr.id, 'Trailer ' || tr.number, 'Registration', tr.registration_expires from trailers tr where tr.active and tr.registration_expires is not null
union all select 'trailer', tr.id, 'Trailer ' || tr.number, 'Annual inspection', tr.inspection_expires from trailers tr where tr.active and tr.inspection_expires is not null
union all select 'person', p.id, p.full_name, 'Driver license', p.license_expires from people p where p.active and p.license_expires is not null
union all select 'person', p.id, p.full_name, 'Medical card', p.medical_card_expires from people p where p.active and p.medical_card_expires is not null
union all select 'document', d.id, d.title, initcap(replace(d.doc_type, '_', ' ')), d.expires_on from documents d where not d.archived and d.expires_on is not null;

grant select on expirations to abn_app;

-- Extend app.make_notifications() to also warn on trailer registration & annual inspection expirations.
do $$
declare
  src text := pg_get_functiondef('app.make_notifications()'::regprocedure);
  anchor text := 'and not exists (select 1 from documents nw where nw.replaces_id = dc.id)';
  addition text := E'\n    union all\n    select tr.org_id, ''Trailer '' || tr.number, x.item, x.d, ''/admin/trailers/'' || tr.id, ''{fleet.view}''\n      from trailers tr cross join lateral (values (''registration'', tr.registration_expires), (''annual inspection'', tr.inspection_expires)) x(item, d)\n     where tr.active and x.d is not null and x.d <= current_date + 90';
  fixed text;
begin
  if src not like '%from trailers tr%' then
    fixed := replace(src, anchor, anchor || addition);
    if fixed = src then
      raise exception 'make_notifications() is not what this migration expects';
    end if;
    execute fixed;
  end if;
end $$;

-- Outbound email queue: allows web actions to queue invite/reset links without ever reading mailbox passwords.
create table if not exists outbound_emails (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  recipient   text not null,
  kind        text not null check (kind in ('invite','reset','notification','pod_chaser','other')),
  subject     text not null,
  body_text   text not null,
  link_url    text,
  status      text not null default 'queued' check (status in ('queued','sending','sent','failed','cancelled')),
  attempts    int not null default 0,
  sent_at     timestamptz,
  last_error  text,
  created_at  timestamptz not null default now(),
  created_by  bigint default app.uid()
);
create index if not exists outbound_emails_pending on outbound_emails (status, created_at) where status in ('queued','failed');

select app.secure('outbound_emails', '{employees.view,settings.view,dispatch.view}', '{employees.edit,employees.manage,settings.edit,settings.manage,dispatch.edit}');
grant select, insert, update on outbound_emails to abn_app;

create or replace function app.claim_outbound_emails(p_limit int default 20)
returns table (
  id bigint,
  org_id bigint,
  recipient text,
  kind text,
  subject text,
  body_text text,
  mailbox_address text,
  imap_host text,
  app_password text
)
language plpgsql security definer set search_path = public as $$
declare
  lim int := greatest(1, least(coalesce(p_limit, 20), 100));
begin
  if current_setting('app.worker', true) is distinct from '1' then
    raise exception 'worker only';
  end if;
  return query
  with picked as (
    select e.id
      from outbound_emails e
     where (e.status = 'queued' or (e.status = 'failed' and e.attempts < 5))
       and exists (select 1 from mailboxes m where m.org_id = e.org_id and m.active)
     order by e.created_at asc, e.id asc
     limit lim
     for update of e skip locked
  ),
  upd as (
    update outbound_emails e
       set status = 'sending', attempts = e.attempts + 1
      from picked p
     where e.id = p.id
    returning e.*
  )
  select u.id, u.org_id, u.recipient, u.kind, u.subject, u.body_text,
         mb.address, mb.imap_host, mb.app_password
    from upd u
    join lateral (
      select m.address, m.imap_host, m.app_password
        from mailboxes m
       where m.org_id = u.org_id and m.active
       order by m.id asc
       limit 1
    ) mb on true
   order by u.id asc;
end $$;

create or replace function app.mark_outbound_email(p_id bigint, p_ok boolean, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('app.worker', true) is distinct from '1' then
    raise exception 'worker only';
  end if;
  if p_ok then
    update outbound_emails
       set status = 'sent', sent_at = now(), last_error = null
     where id = p_id;
  else
    update outbound_emails
       set status = 'failed', last_error = left(coalesce(p_error, 'delivery failed'), 500)
     where id = p_id;
  end if;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.claim_outbound_emails(int) to abn_app;
grant execute on function app.mark_outbound_email(bigint, boolean, text) to abn_app;
