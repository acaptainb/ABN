-- Customer portal: one customer's own loads and invoices, read-only, without a login. The link is the key: long, random, expires, can be turned off.
-- It shows invoices, so only people who work with finance may make or see a link (a dispatcher could otherwise read balances through it).
-- It never shows: the rate of a load, the driver, notes, draft or void invoices, anything of another customer. An invoice sold to a factoring
-- company says whom to pay, like the invoice itself does.
set client_min_messages = warning;

create table if not exists customer_portal_links (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  customer_id  bigint not null references customers on delete cascade,
  token        text not null unique check (length(token) >= 40),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  last_seen_at timestamptz,
  views        int not null default 0,
  created_at   timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create index if not exists customer_portal_links_cust on customer_portal_links (customer_id);

select app.secure('customer_portal_links', '{finance.view}', '{finance.edit}');
grant select, update (revoked_at) on customer_portal_links to abn_app;
create trigger customer_portal_links_touch before insert or update on customer_portal_links for each row execute function app.touch();
create trigger customer_portal_links_audit after insert or update of revoked_at on customer_portal_links for each row execute function app.audit();
create trigger customer_portal_links_same_org before insert or update on customer_portal_links for each row execute function app.check_org_refs('customer_id:customers');

create or replace function app.create_customer_portal_link(p_customer bigint, p_days int default 90) returns text
language plpgsql security definer set search_path = public as $$
declare
  c record;
  days int := greatest(8, least(coalesce(p_days, 90), 365));
  v_token text;
begin
  if app.org_id() is null or not app.can('finance.edit') then
    raise exception 'Only people who manage finance can share a customer''s invoices';
  end if;
  select id, org_id, active, merged_into into c
    from customers
   where id = p_customer and org_id = app.org_id();
  if c.id is null then raise exception 'Customer not found'; end if;
  if not c.active or c.merged_into is not null then
    raise exception 'Customer must be active and not merged';
  end if;

  select token into v_token
    from customer_portal_links
   where customer_id = c.id and revoked_at is null and expires_at > now() + interval '7 days'
   order by id desc limit 1;
  if v_token is not null then return v_token; end if;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into customer_portal_links (org_id, customer_id, token, expires_at)
  values (c.org_id, c.id, v_token, now() + make_interval(days => days));
  return v_token;
end $$;

create or replace function app.customer_portal(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k record;
  cust record;
  o record;
  v_cust bigint;
begin
  if length(coalesce(p_token, '')) < 40 then return null; end if;
  select * into k from customer_portal_links
   where token = p_token and revoked_at is null and expires_at > now();
  if k.id is null then return null; end if;

  -- merged into another record since the link was made: show that one
  select coalesce(merged_into, id) into v_cust from customers where id = k.customer_id and org_id = k.org_id and (active or merged_into is not null);
  select id, name, mc into cust from customers where id = v_cust and org_id = k.org_id and active;
  if cust.id is null then return null; end if;

  select id, name into o from orgs where id = k.org_id and active;
  if o.id is null then return null; end if;
  update customer_portal_links set views = views + 1, last_seen_at = now() where id = k.id;

  return jsonb_build_object(
    'org', jsonb_build_object('name', o.name),
    'customer', jsonb_build_object('name', cust.name, 'mc', cust.mc),
    'expires_at', k.expires_at,
    'loads', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'load_number', coalesce(l.load_number, l.trip_id, '#' || l.id),
        'reference_numbers', l.reference_numbers,
        'dispatch_status', l.dispatch_status,
        'pu_date', l.pu_date,
        'del_date', l.del_date,
        'origin_city', l.origin_city,
        'origin_state', l.origin_state,
        'dest_city', l.dest_city,
        'dest_state', l.dest_state,
        'equipment', l.equipment,
        'pod_verified', l.pod_verified,
        'carrier', e.name,
        'track_token', (
          select lt.token from load_tracking_links lt
           where lt.load_id = l.id and lt.revoked_at is null and lt.expires_at > now()
           order by lt.id desc limit 1
        )
      ) order by coalesce(l.pu_date, current_date) desc, l.id desc), '[]'::jsonb)
      from (
        select * from loads x
         where customer_id = v_cust and org_id = k.org_id and void_key = 0 and not exists (select 1 from loads c where c.corrects_id = x.id)
           and dispatch_status <> 'cancelled'
         order by coalesce(pu_date, current_date) desc, id desc
         limit 60
      ) l
      join entities e on e.id = l.entity_id
    ),
    'invoices', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'invoice_number', i.invoice_number,
        'issue_date', i.issue_date,
        'due_date', i.due_date,
        'total_cents', b.total_cents,
        'paid_cents', b.paid_cents,
        'balance_cents', b.balance_cents,
        'display_status', b.display_status,
        'entity', e.name,
        'pay_to', (select concat_ws(', ', fc.name, nullif(regexp_replace(trim(fc.remit_to), '\s*\n\s*', ', ', 'g'), '')) from factored_invoices fi join factoring_batches fb on fb.id = fi.batch_id
                     join factoring_companies fc on fc.id = fb.company_id where fi.invoice_id = i.id and fi.status = 'open' limit 1)
      ) order by i.issue_date desc, i.id desc), '[]'::jsonb)
      from (
        select * from invoices
         where customer_id = v_cust and org_id = k.org_id
           and status not in ('draft', 'void')
         order by issue_date desc, id desc
         limit 60
      ) i
      join invoice_balances b on b.invoice_id = i.id
      join entities e on e.id = i.entity_id
    )
  );
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.create_customer_portal_link(bigint, int), app.customer_portal(text) to abn_app;
