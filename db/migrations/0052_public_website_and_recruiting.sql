-- Public company website, broker/quote inquiry inbox, and driver recruitment applications (Phase 6 §3A).
-- Public pages read only published org_sites + active carrier names/USDOT/MC via app.public_site().
-- Nothing private (loads, financials, drivers, trucks) is ever exposed.
set client_min_messages = warning;

create table org_sites (
  org_id            bigint primary key references orgs default app.org_id(),
  slug              text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  headline          text,
  about             text,
  services          text,
  lanes_served      text,
  equipment_summary text,
  contact_phone     text,
  contact_email     text,
  hiring_open       boolean not null default true,
  hiring_pitch      text,
  announcements     text,
  published         boolean not null default false,
  created_at        timestamptz not null default now(),
  created_by        bigint,
  updated_at        timestamptz not null default now(),
  updated_by        bigint
);
select app.secure('org_sites', '{settings.view}', '{settings.edit,settings.manage}');
grant select, insert, update on org_sites to abn_app;
create trigger org_sites_touch before insert or update on org_sites for each row execute function app.touch();
create trigger org_sites_audit after insert or update or delete on org_sites for each row execute function app.audit();

create table website_inquiries (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  kind       text not null default 'quote' check (kind in ('quote','contact')),
  name       text not null check (length(trim(name)) >= 2),
  company    text,
  email      text,
  phone      text,
  lane       text,
  message    text not null check (length(trim(message)) >= 5),
  status     text not null default 'new' check (status in ('new','contacted','closed')),
  created_at timestamptz not null default now(),
  created_by bigint,
  updated_at timestamptz,
  updated_by bigint
);
create index website_inquiries_org on website_inquiries (org_id, status, created_at desc);
select app.secure('website_inquiries', '{dispatch.view,settings.view}', '{dispatch.edit,settings.edit,settings.manage}');
grant select, update on website_inquiries to abn_app;
create trigger website_inquiries_touch before insert or update on website_inquiries for each row execute function app.touch();

create table driver_applications (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  full_name  text not null check (length(trim(full_name)) >= 2),
  phone      text not null check (length(trim(phone)) >= 7),
  email      text,
  cdl_number text,
  cdl_state  text,
  years_exp  int check (years_exp is null or years_exp between 0 and 70),
  team_pref  text not null default 'solo' check (team_pref in ('solo','team','owner_op','either')),
  home_city  text,
  home_state text,
  notes      text,
  status     text not null default 'new' check (status in ('new','reviewing','hired','declined')),
  person_id  bigint references people,
  created_at timestamptz not null default now(),
  created_by bigint,
  updated_at timestamptz,
  updated_by bigint
);
create index driver_applications_org on driver_applications (org_id, status, created_at desc);
select app.secure('driver_applications', '{drivers.view,employees.view,settings.view}', '{drivers.edit,employees.edit,settings.edit}');
grant select, update on driver_applications to abn_app;
create trigger driver_applications_touch before insert or update on driver_applications for each row execute function app.touch();

create or replace function app.public_site(p_slug text default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'org_id', o.id,
    'slug', s.slug,
    'name', o.name,
    'headline', s.headline,
    'about', s.about,
    'services', s.services,
    'lanes_served', s.lanes_served,
    'equipment_summary', s.equipment_summary,
    'contact_phone', s.contact_phone,
    'contact_email', s.contact_email,
    'hiring_open', s.hiring_open,
    'hiring_pitch', s.hiring_pitch,
    'announcements', s.announcements,
    'carriers', coalesce((
      select jsonb_agg(jsonb_build_object('name', e.name, 'usdot', e.usdot, 'mc', e.mc) order by e.id)
        from entities e
       where e.org_id = o.id and e.active
    ), '[]'::jsonb)
  )
  from org_sites s
  join orgs o on o.id = s.org_id
  where s.published and o.active
    and (p_slug is null or s.slug = lower(trim(p_slug)))
  order by s.org_id
  limit 1
$$;

create or replace function app.submit_site_inquiry(
  p_slug    text,
  p_kind    text,
  p_name    text,
  p_company text,
  p_email   text,
  p_phone   text,
  p_lane    text,
  p_message text
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_org bigint;
  v_id bigint;
  v_kind text := case when p_kind = 'contact' then 'contact' else 'quote' end;
begin
  select s.org_id into v_org
    from org_sites s join orgs o on o.id = s.org_id
   where s.published and o.active and s.slug = lower(trim(coalesce(p_slug, '')))
   limit 1;
  if v_org is null then raise exception 'Website not found or not published'; end if;
  if length(trim(coalesce(p_email, ''))) = 0 and length(trim(coalesce(p_phone, ''))) = 0 then
    raise exception 'Provide an email or phone number';
  end if;
  insert into website_inquiries (org_id, kind, name, company, email, phone, lane, message)
  values (
    v_org,
    v_kind,
    left(trim(p_name), 120),
    nullif(left(trim(coalesce(p_company, '')), 120), ''),
    nullif(left(trim(coalesce(p_email, '')), 160), ''),
    nullif(left(trim(coalesce(p_phone, '')), 40), ''),
    nullif(left(trim(coalesce(p_lane, '')), 160), ''),
    left(trim(p_message), 2000)
  )
  returning id into v_id;

  perform app.notify(
    v_org,
    '{dispatch.view,settings.view}',
    'website_inquiry',
    'New ' || v_kind || ' inquiry from ' || left(trim(p_name), 60),
    coalesce(nullif(trim(p_company), ''), nullif(trim(p_lane), ''), left(trim(p_message), 120)),
    '/admin/website',
    'info',
    'inquiry:' || v_id
  );
  return v_id;
end $$;

create or replace function app.submit_driver_application(
  p_slug       text,
  p_full_name  text,
  p_phone      text,
  p_email      text,
  p_cdl_number text,
  p_cdl_state  text,
  p_years_exp  int,
  p_team_pref  text,
  p_home_city  text,
  p_home_state text,
  p_notes      text
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_org bigint;
  v_id bigint;
  v_pref text := case when p_team_pref in ('solo','team','owner_op','either') then p_team_pref else 'solo' end;
begin
  select s.org_id into v_org
    from org_sites s join orgs o on o.id = s.org_id
   where s.published and o.active and s.hiring_open and s.slug = lower(trim(coalesce(p_slug, '')))
   limit 1;
  if v_org is null then raise exception 'Careers page is closed or not published'; end if;
  insert into driver_applications (
    org_id, full_name, phone, email, cdl_number, cdl_state, years_exp, team_pref, home_city, home_state, notes
  )
  values (
    v_org,
    left(trim(p_full_name), 120),
    left(trim(p_phone), 40),
    nullif(left(trim(coalesce(p_email, '')), 160), ''),
    nullif(left(trim(coalesce(p_cdl_number, '')), 40), ''),
    nullif(upper(left(trim(coalesce(p_cdl_state, '')), 2)), ''),
    p_years_exp,
    v_pref,
    nullif(left(trim(coalesce(p_home_city, '')), 80), ''),
    nullif(upper(left(trim(coalesce(p_home_state, '')), 2)), ''),
    nullif(left(trim(coalesce(p_notes, '')), 2000), '')
  )
  returning id into v_id;

  perform app.notify(
    v_org,
    '{drivers.edit,employees.edit}',
    'driver_application',
    'New driver application: ' || left(trim(p_full_name), 60),
    coalesce(nullif(trim(p_home_city), '') || ', ' || nullif(upper(trim(p_home_state)), ''), trim(p_phone)),
    '/admin/website',
    'info',
    'drvapp:' || v_id
  );
  return v_id;
end $$;

create or replace function app.hire_driver_application(p_app_id bigint, p_entity_id bigint, p_role text default 'driver') returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_org bigint := app.org_id();
  a driver_applications;
  v_pid bigint;
  v_role text := case when p_role = 'owner' then 'owner' else 'driver' end;
begin
  if v_org is null or not app.can('drivers.create', 'drivers.edit') then
    raise exception 'Your role can''t create drivers';
  end if;
  select * into a from driver_applications where id = p_app_id and org_id = v_org for update;
  if a.id is null then raise exception 'Application not found'; end if;
  if a.person_id is not null then return a.person_id; end if;
  if not exists (select 1 from entities where id = p_entity_id and org_id = v_org) then
    raise exception 'Company not found';
  end if;
  insert into people (
    org_id, entity_id, full_name, role, phone, email, hire_date, license_number, license_state, notes
  )
  values (
    v_org, p_entity_id, a.full_name, v_role, a.phone, a.email, current_date, a.cdl_number, a.cdl_state,
    concat_ws(' | ', 'Hired from website application #' || a.id, case when a.home_city is not null then a.home_city || ', ' || coalesce(a.home_state, '') end, a.notes)
  )
  returning id into v_pid;
  update driver_applications set status = 'hired', person_id = v_pid, updated_at = now(), updated_by = app.uid() where id = a.id;
  return v_pid;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.public_site(text), app.submit_site_inquiry(text, text, text, text, text, text, text, text),
  app.submit_driver_application(text, text, text, text, text, text, int, text, text, text, text),
  app.hire_driver_application(bigint, bigint, text) to abn_app;
