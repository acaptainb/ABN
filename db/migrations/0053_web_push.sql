-- Web Push subscriptions (PWA notifications, Phase 4 §11.6).
-- Each user manages only their own browser/phone push subscriptions and per-kind opt-in.
set client_min_messages = warning;

create table push_subscriptions (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  user_id      bigint not null references users default app.uid(),
  endpoint     text not null,
  p256dh       text not null,
  auth         text not null,
  user_agent   text,
  active       boolean not null default true,
  last_sent_at timestamptz,
  last_error   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (user_id, endpoint)
);
create index push_subscriptions_user on push_subscriptions (user_id) where active;

alter table push_subscriptions enable row level security;
alter table push_subscriptions force row level security;
create policy push_subscriptions_self on push_subscriptions for all
  using (user_id = app.uid() or (org_id = (select app.org_id()) and current_setting('app.worker', true) = '1'))
  with check (user_id = app.uid() and org_id = (select app.org_id()));
grant select, insert, update, delete on push_subscriptions to abn_app;

alter table notification_prefs
  add column if not exists push boolean not null default false;

revoke execute on all functions in schema app from public;
