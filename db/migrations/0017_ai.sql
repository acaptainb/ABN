-- ABN AI: conversations and messages (who asked what, what the AI looked up, whether its numbers checked out)
set client_min_messages = warning;
create table ai_conversations (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  user_id    bigint not null references users default app.uid(),
  title      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table ai_messages (
  id              bigint generated always as identity primary key,
  org_id          bigint not null references orgs default app.org_id(),
  conversation_id bigint not null references ai_conversations on delete cascade,
  role            text not null check (role in ('user','assistant')),
  content         text not null,
  tool_calls      jsonb not null default '[]',     -- what it looked up (name, input, row count)
  sources         jsonb not null default '[]',     -- links to records it used
  verified        boolean,                         -- every number in the answer was found in the data
  unverified      jsonb not null default '[]',     -- numbers it couldn't match
  provider        text, model text,
  created_at      timestamptz not null default now()
);
create index ai_messages_conv on ai_messages (conversation_id, id);
alter table ai_conversations enable row level security; alter table ai_conversations force row level security;
alter table ai_messages enable row level security; alter table ai_messages force row level security;
-- you see your own conversations; owners/admins can review everyone's (accountability)
create policy ai_conv_rw on ai_conversations for all
  using (org_id = (select app.org_id()) and (user_id = app.uid() or (select app.can('employees.manage'))))
  with check (org_id = (select app.org_id()) and user_id = app.uid() and (select app.can('ai.view')));
create policy ai_msg_rw on ai_messages for all
  using (org_id = (select app.org_id()) and exists (select 1 from ai_conversations c where c.id = conversation_id))
  with check (org_id = (select app.org_id()) and (select app.can('ai.view')));
grant select, insert, update, delete on ai_conversations, ai_messages to abn_app;

-- documents: when text extraction last ran (null = not yet)
alter table documents add column text_extracted_at timestamptz;
-- AI provider settings visible in Admin → Settings
insert into settings (org_id, key, value) select id, 'ai_provider', '"auto"' from orgs on conflict do nothing;
