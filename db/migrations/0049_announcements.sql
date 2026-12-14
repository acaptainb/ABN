-- Announcements: one message from the office to everyone, the drivers or the office staff, in the app and in Telegram.
--   app.my_announcements()          what the signed-in person should see, newest first, with when they confirmed it
--   app.confirm_announcement(id)    "I read it"
--   app.announcement_status(id)     for the sender: who can be reached, how, and who confirmed
-- The text can't change after it's sent, because people confirm that exact text. A wrong one is withdrawn and sent again.
set client_min_messages = warning;

create table announcements (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  title        text not null check (length(trim(title)) between 1 and 200),
  body         text not null check (length(trim(body)) between 1 and 3000),       -- fits in one Telegram message
  audience     text not null check (audience in ('everyone','drivers','office')),
  entity_id    bigint references entities,                                        -- only this company's drivers
  needs_confirm boolean not null default false,
  expires_on   date,
  withdrawn_at timestamptz,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (entity_id is null or audience = 'drivers')
);
create index announcements_recent on announcements (org_id, created_at desc);
select app.secure('announcements', '{employees.view,employees.edit,drivers.edit,settings.edit}', '{employees.edit,drivers.edit,settings.edit}');
grant select, insert, update (withdrawn_at, expires_on) on announcements to abn_app;
create trigger announcements_touch before insert or update on announcements for each row execute function app.touch();
create trigger announcements_audit after insert or update or delete on announcements for each row execute function app.audit();
create trigger announcements_same_org before insert or update on announcements for each row execute function app.check_org_refs('entity_id:entities');

create table announcement_confirmations (          -- written only by the functions below
  announcement_id bigint not null references announcements,
  org_id          bigint not null references orgs,
  person_id       bigint references people,
  user_id         bigint references users,
  via             text not null check (via in ('app','telegram')),
  confirmed_at    timestamptz not null default now(),
  check (num_nonnulls(person_id, user_id) >= 1),
  unique (announcement_id, person_id), unique (announcement_id, user_id)
);
alter table announcement_confirmations enable row level security;
alter table announcement_confirmations force row level security;

-- Everyone it is meant for, also drivers who can't be reached yet (no login and no Telegram)
create or replace function app.announcement_targets(p_id bigint) returns table (person_id bigint, user_id bigint, name text, driver boolean, link_id bigint)
language sql stable security definer set search_path = public as $$
  with a as (select * from announcements where id = p_id),
  drv as (select p.id person_id, u.id user_id, p.full_name as name from a join people p on p.org_id = a.org_id and p.active and p.status <> 'inactive' and p.role in ('driver','owner')
            left join lateral (select x.id from users x where x.org_id = p.org_id and x.person_id = p.id and x.active order by x.id limit 1) u on true
           where a.audience in ('everyone','drivers') and (a.entity_id is null or p.entity_id = a.entity_id)),
  office as (select null::bigint person_id, u.id user_id, u.name from a join users u on u.org_id = a.org_id and u.active join roles r on r.id = u.role_id
              where a.audience in ('everyone','office') and (r.is_owner or r.perms && '{dashboard.view,dispatch.view,fleet.view,drivers.view,finance.view,reports.view}')
                and not exists (select 1 from drv where drv.user_id = u.id))
  select t.person_id, t.user_id, t.name, t.driver, l.id from (select *, true driver from drv union all select *, false from office) t
    left join lateral (select x.id from telegram_links x where x.active and x.org_id = (select org_id from a) and (x.person_id = t.person_id or x.user_id = t.user_id) order by x.last_seen_at desc nulls last, x.id limit 1) l on true
$$;

create or replace function app.announcement_confirm(p_id bigint, p_org bigint, p_person bigint, p_user bigint, p_via text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from announcements where id = p_id and org_id = p_org and withdrawn_at is null)
     or not exists (select 1 from app.announcement_targets(p_id) t where t.person_id = p_person or t.user_id = p_user) then return false; end if;
  if not exists (select 1 from announcement_confirmations c where c.announcement_id = p_id and (c.person_id = p_person or c.user_id = p_user)) then
    insert into announcement_confirmations (announcement_id, org_id, person_id, user_id, via) values (p_id, p_org, p_person, p_user, p_via) on conflict do nothing;
  end if;
  update notifications n set read_at = now() where n.user_id = p_user and n.read_at is null and n.dedupe_key in ('ann:' || p_id, 'ann:' || p_id || ':2');
  return true;
end $$;

create or replace function app.confirm_announcement(p_id bigint) returns boolean
language sql security definer set search_path = public as $$
  select app.org_id() is not null and app.announcement_confirm(p_id, app.org_id(), app.person_id(), app.uid(), 'app')
$$;
create or replace function app.telegram_confirm_announcement(p_chat bigint, p_id bigint) returns boolean
language plpgsql security definer set search_path = public as $$
declare l telegram_links := app.telegram_link(p_chat);
begin
  if l.id is null then return false; end if;
  return app.announcement_confirm(p_id, l.org_id, coalesce(l.person_id, (select person_id from users where id = l.user_id)), l.user_id, 'telegram');
end $$;

create or replace function app.my_announcements() returns table (id bigint, title text, body text, needs_confirm boolean, sent_at timestamptz, sent_by text, expires_on date, confirmed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select a.id, a.title, a.body, a.needs_confirm, a.created_at, u.name, a.expires_on, c.confirmed_at
    from announcements a left join users u on u.id = a.created_by
    left join lateral (select x.confirmed_at from announcement_confirmations x where x.announcement_id = a.id and (x.user_id = app.uid() or x.person_id = app.person_id()) limit 1) c on true
   where a.org_id = app.org_id() and a.withdrawn_at is null and a.created_at > now() - interval '1 year'
     and (a.expires_on is null or a.expires_on >= (now() at time zone app.org_tz(a.org_id))::date)
     and exists (select 1 from app.announcement_targets(a.id) t where t.user_id = app.uid())
   order by a.created_at desc limit 100
$$;

create or replace function app.announcement_status(p_id bigint) returns table (name text, person_id bigint, driver boolean, has_login boolean, has_telegram boolean, confirmed_at timestamptz, via text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not app.can('employees.view', 'employees.edit', 'drivers.edit', 'settings.edit') or not exists (select 1 from announcements a where a.id = p_id and a.org_id = app.org_id()) then return; end if;
  return query select t.name, t.person_id, t.driver, t.user_id is not null, t.link_id is not null, c.confirmed_at, c.via
                 from app.announcement_targets(p_id) t
                 left join lateral (select x.confirmed_at, x.via from announcement_confirmations x where x.announcement_id = p_id and (x.person_id = t.person_id or x.user_id = t.user_id) limit 1) c on true
                order by c.confirmed_at is not null, t.name;
end $$;

-- p_round 1 = sent now, 2 = the reminder a day later to those who haven't confirmed
create or replace function app.announcement_send(p_id bigint, p_round int) returns int
language plpgsql security definer set search_path = public as $$
declare a announcements; t record; n int := 0; k text := 'ann:' || p_id || case when p_round = 2 then ':2' else '' end;
begin
  select * into a from announcements where id = p_id;
  for t in select x.* from app.announcement_targets(p_id) x where x.user_id is distinct from a.created_by
            and (p_round = 1 or not exists (select 1 from announcement_confirmations c where c.announcement_id = p_id and (c.person_id = x.person_id or c.user_id = x.user_id))) loop
    if t.user_id is not null then
      n := n + app.notify(a.org_id, '{}', 'announcement', case when p_round = 2 then 'Please confirm: ' else '' end || a.title, left(a.body, 200), case when t.driver then '/portal' else '/announcements' end, 'info', k, t.user_id);
    end if;
    if t.link_id is not null then
      insert into telegram_outbox (org_id, link_id, kind, title, body, data, dedupe_key)
      values (a.org_id, t.link_id, 'announcement', a.title, a.body, jsonb_build_object('id', a.id, 'confirm', a.needs_confirm, 'again', p_round = 2), k) on conflict do nothing;
    end if;
  end loop;
  return n;
end $$;

create or replace function app.announcement_sent() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then perform app.announcement_send(new.id, 1);
  elsif new.withdrawn_at is not null and old.withdrawn_at is null then                 -- not sent yet: never send it; unread: take it away
    delete from telegram_outbox where org_id = new.org_id and sent_at is null and dedupe_key in ('ann:' || new.id, 'ann:' || new.id || ':2');
    delete from notifications where org_id = new.org_id and dedupe_key in ('ann:' || new.id, 'ann:' || new.id || ':2');
  end if;
  return null;
end $$;
create trigger announcements_send after insert or update on announcements for each row execute function app.announcement_sent();

-- One reminder, the next day, between 8:00 and 20:00 company time
create or replace function app.run_announcements() returns int
language plpgsql security definer set search_path = public as $$
declare a record; n int := 0;
begin
  for a in select x.id from announcements x where x.needs_confirm and x.withdrawn_at is null and x.created_at between now() - interval '3 days' and now() - interval '20 hours'
              and (x.expires_on is null or x.expires_on >= (now() at time zone app.org_tz(x.org_id))::date) and extract(hour from now() at time zone app.org_tz(x.org_id)) between 8 and 19 loop
    n := n + app.announcement_send(a.id, 2);
  end loop;
  return n;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.confirm_announcement(bigint), app.telegram_confirm_announcement(bigint, bigint), app.my_announcements(), app.announcement_status(bigint), app.run_announcements() to abn_app;
