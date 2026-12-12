-- Phase 3: email reader + AI document reader → AI inbox (a person approves everything the AI found).
set client_min_messages = warning;

create table email_messages (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  mailbox       text not null,                 -- which account it came from
  message_id    text not null,                 -- RFC Message-ID (dedupe)
  from_addr     text, from_name text, to_addr text,
  subject       text,
  received_at   timestamptz,
  body_text     text,                          -- plain text, trimmed
  attachments   int not null default 0,
  status        text not null default 'new' check (status in ('new','read','ignored','error')),
  kind          text,                          -- what the reader decided it was
  error         text,
  processed_at  timestamptz,
  created_at    timestamptz not null default now(),
  unique (org_id, mailbox, message_id)
);
create index email_messages_status on email_messages (org_id, status, received_at desc);
alter table documents add column email_id bigint references email_messages;

create table ai_inbox (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  source        text not null check (source in ('email','upload','telegram')),
  email_id      bigint references email_messages,
  document_id   bigint references documents,
  kind          text not null check (kind in ('load_draft','document','payment','other')),
  doc_kind      text,                          -- rate_confirmation, bol, pod, remittance…
  title         text not null,
  extracted     jsonb not null,                -- fields + evidence quotes, exactly as the AI returned them
  checks        jsonb not null default '[]',   -- deterministic checks [{name, ok, detail}]
  suggestions   jsonb not null default '{}',   -- matches found by code: customer_id, load_id, invoice ids…
  status        text not null default 'new' check (status in ('new','approved','rejected','error')),
  provider      text, model text,
  result_load_id bigint references loads,
  result_note   text,
  reviewed_by   bigint references users, reviewed_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index ai_inbox_status on ai_inbox (org_id, status, created_at desc);

select app.secure('email_messages', '{dispatch.view,finance.view}', '{dispatch.edit,finance.edit,imports.create}');
select app.secure('ai_inbox',       '{dispatch.view,finance.view}', '{dispatch.edit,finance.edit,imports.create}');
grant select, insert, update on email_messages, ai_inbox to abn_app;
create trigger ai_inbox_audit after insert or update on ai_inbox for each row execute function app.audit();
create trigger ai_inbox_same_org before insert or update on ai_inbox
  for each row execute function app.check_org_refs('email_id:email_messages','document_id:documents','result_load_id:loads');
create trigger documents_email_same_org before insert or update on documents
  for each row execute function app.check_org_refs('email_id:email_messages');
alter table documents drop constraint documents_source_check;
alter table documents add constraint documents_source_check check (source in ('upload','email','telegram','driver','system'));

-- People who should see AI inbox items count toward the sidebar badge
create or replace view ai_inbox_open with (security_invoker = true) as
select count(*)::int n from ai_inbox where status = 'new';
grant select on ai_inbox_open to abn_app;
