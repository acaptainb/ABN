-- Telegram as a source of company knowledge: the old group chat (Telegram Desktop export) and new messages in connected groups.
--   telegram_chats      groups ABN may listen to. Only someone who may change settings can connect one; the bot leaves every other group
--   telegram_senders    who writes there, matched to a driver or an office user (a person confirms guesses)
--   telegram_messages   what was written, never changed afterwards (edits are kept next to the original)
--   telegram_facts      what the local AI found, always with the exact quote. A proposal until a person approves it
--   telegram_words      words and nicknames of this company, given to the AI with every question
-- Nothing leaves this computer. Who may read: people who dispatch or manage drivers.
set client_min_messages = warning;

create table telegram_chats (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  chat_id      bigint not null,                         -- Telegram's own number, as the bot sees it (groups are negative)
  title        text not null,
  listening    boolean not null default false,          -- the bot saves new messages
  connected_at timestamptz, connected_by bigint references users, disconnected_at timestamptz,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, chat_id)
);
create unique index telegram_chats_one_listener on telegram_chats (chat_id) where listening;     -- a group belongs to one company

create table telegram_senders (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  telegram_id bigint not null,
  name        text not null,
  username    text,
  person_id   bigint references people,
  user_id     bigint references users,
  confirmed   boolean not null default false,           -- false: person_id is ABN's guess from the name
  ignored     boolean not null default false,           -- not from the company: kept, but nothing is looked for in their messages
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  unique (org_id, telegram_id)
);

create table telegram_messages (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  chat        bigint not null references telegram_chats,
  message_id  bigint not null,
  sent_at     timestamptz not null,
  sender      bigint references telegram_senders,
  reply_to    bigint,
  text        text,
  edits       jsonb,                                    -- [{"at","text"}], later versions
  media       text check (media in ('photo','file','voice','video','sticker','location','contact','other')),
  file_name   text, mime text, stored_path text, sha256 text,       -- null path: the file wasn't in the export
  lat numeric(9,6), lon numeric(9,6),
  source      text not null check (source in ('export','bot')),
  -- worked out by code (ingest/telegram_history.py), not by AI
  truck_id    bigint references trucks, load_id bigint references loads, link_reason text,
  document_id bigint references documents,
  media_checked_at timestamptz,                         -- photo looked at: paper or not
  read_at     timestamptz,                              -- looked at by the AI
  created_at  timestamptz not null default now(),
  unique (chat, message_id)
);
create index telegram_messages_time on telegram_messages (org_id, sent_at desc);
create index telegram_messages_unread on telegram_messages (chat, sent_at) where read_at is null;
create index telegram_messages_truck on telegram_messages (truck_id, sent_at desc) where truck_id is not null;
create index telegram_messages_load on telegram_messages (load_id) where load_id is not null;
create index telegram_messages_sender on telegram_messages (sender, sent_at desc);
create index telegram_messages_media on telegram_messages (org_id) where media in ('photo','file') and stored_path is not null and media_checked_at is null;

create table telegram_facts (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  message     bigint not null references telegram_messages,       -- the message with the quote
  context     bigint[] not null,                                  -- the conversation the AI was shown
  kind        text not null check (kind in ('breakdown','repair_cost','delay','accident','ticket','detention','fuel','money','days_off','load_status','facility','other')),
  summary     text not null,                                      -- in English
  quote       text not null,                                      -- exactly as written
  happened_at timestamptz not null,
  truck_id    bigint references trucks, person_id bigint references people, load_id bigint references loads,
  amount_cents bigint,
  checks      jsonb not null default '[]',
  status      text not null default 'new' check (status in ('new','approved','rejected')),
  proposed    jsonb not null,                                     -- as the AI said it, for learning
  corrected   boolean not null default false,
  model       text,
  reviewed_by bigint references users, reviewed_at timestamptz,
  created_at  timestamptz not null default now()
);
create index telegram_facts_open on telegram_facts (org_id, happened_at desc) where status = 'new';
create index telegram_facts_truck on telegram_facts (truck_id) where status = 'approved';
create index telegram_facts_person on telegram_facts (person_id) where status = 'approved';
create index telegram_facts_message on telegram_facts (message);

create table telegram_words (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs default app.org_id(),
  word       text not null check (length(trim(word)) between 1 and 80),
  meaning    text not null check (length(trim(meaning)) between 1 and 200),
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint
);
create unique index telegram_words_once on telegram_words (org_id, lower(word));

do $$
declare t text;
begin
  foreach t in array array['telegram_chats','telegram_senders','telegram_messages','telegram_facts','telegram_words'] loop
    perform app.secure(t, '{dispatch.edit,drivers.edit}', case t when 'telegram_chats' then '{settings.edit}'::text[] when 'telegram_messages' then '{settings.edit}' else '{dispatch.edit,drivers.edit}' end);
  end loop;
  foreach t in array array['telegram_chats','telegram_senders','telegram_words'] loop
    execute format('create trigger %I before insert or update on %I for each row execute function app.touch()', t || '_touch', t);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function app.audit()', t || '_audit', t);
  end loop;
end $$;
create trigger telegram_facts_audit after update on telegram_facts for each row execute function app.audit();
create trigger telegram_chats_same_org before insert or update on telegram_chats for each row execute function app.check_org_refs('connected_by:users');
create trigger telegram_senders_same_org before insert or update on telegram_senders for each row execute function app.check_org_refs('person_id:people', 'user_id:users');
create trigger telegram_messages_same_org before insert or update on telegram_messages for each row execute function app.check_org_refs('chat:telegram_chats', 'sender:telegram_senders', 'truck_id:trucks', 'load_id:loads', 'document_id:documents');
create trigger telegram_facts_same_org before insert or update on telegram_facts for each row execute function app.check_org_refs('message:telegram_messages', 'truck_id:trucks', 'person_id:people', 'load_id:loads', 'reviewed_by:users');

grant select, insert, update on telegram_chats, telegram_senders to abn_app;
grant select, insert, update (edits, truck_id, load_id, link_reason, document_id, media_checked_at, read_at, stored_path, sha256, mime) on telegram_messages to abn_app;
grant select, insert, update (kind, summary, truck_id, person_id, load_id, amount_cents, status, corrected, reviewed_by, reviewed_at) on telegram_facts to abn_app;
grant select, insert, update, delete on telegram_words to abn_app;
grant select on telegram_chats, telegram_senders, telegram_messages, telegram_facts, telegram_words to abn_ai;
grant usage on all sequences in schema public to abn_app;

-- ───────────── the bot in a group (it has no user, only the worker mark) ─────────────
-- Adding the bot connects the group only when the person adding it has linked their own Telegram and may change settings.
create or replace function app.telegram_group_added(p_chat bigint, p_title text, p_by bigint) returns boolean
language plpgsql security definer set search_path = public as $$
declare l telegram_links;
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  select t.* into l from telegram_links t join users u on u.id = t.user_id and u.active join roles r on r.id = u.role_id
   where t.active and t.chat_id = p_by and (r.is_owner or 'settings.edit' = any(r.perms));
  if l.id is null or p_chat >= 0 then return false; end if;
  if exists (select 1 from telegram_chats where chat_id = p_chat and listening and org_id <> l.org_id) then return false; end if;
  insert into telegram_chats (org_id, chat_id, title, listening, connected_at, connected_by) values (l.org_id, p_chat, left(coalesce(nullif(trim(p_title), ''), 'Group'), 200), true, now(), l.user_id)
  on conflict (org_id, chat_id) do update set title = excluded.title, listening = true, connected_at = now(), connected_by = excluded.connected_by, disconnected_at = null;
  return true;
end $$;

create or replace function app.telegram_group_org(p_chat bigint) returns bigint
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  return (select c.org_id from telegram_chats c join orgs o on o.id = c.org_id and o.active where c.chat_id = p_chat and c.listening);
end $$;

create or replace function app.telegram_group_left(p_chat bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  update telegram_chats set listening = false, disconnected_at = now() where chat_id = p_chat and listening;
end $$;

-- Telegram gives a group a new number when it becomes a "supergroup"
create or replace function app.telegram_group_moved(p_old bigint, p_new bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  update telegram_chats c set chat_id = p_new where c.chat_id = p_old and c.listening and not exists (select 1 from telegram_chats x where x.chat_id = p_new and x.org_id = c.org_id);
end $$;

create or replace function app.telegram_group_message(p_chat bigint, m jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare c telegram_chats; v_sender bigint; v_id bigint; v_tg bigint := (m->>'from_id')::bigint;
begin
  if coalesce(current_setting('app.worker', true), '') <> '1' then raise exception 'Only the worker can do this'; end if;
  select * into c from telegram_chats where chat_id = p_chat and listening;
  if c.id is null then return null; end if;
  if v_tg is not null then
    insert into telegram_senders (org_id, telegram_id, name, username, person_id, user_id, confirmed)
    select c.org_id, v_tg, left(coalesce(nullif(trim(m->>'from'), ''), 'Unknown'), 200), m->>'username', l.person_id, l.user_id, l.id is not null
      from (select 1) one left join telegram_links l on l.active and l.org_id = c.org_id and l.chat_id = v_tg
    on conflict (org_id, telegram_id) do update set username = coalesce(excluded.username, telegram_senders.username),
      person_id = case when excluded.confirmed and not telegram_senders.confirmed then excluded.person_id else telegram_senders.person_id end,
      user_id = case when excluded.confirmed and not telegram_senders.confirmed then excluded.user_id else telegram_senders.user_id end,
      confirmed = telegram_senders.confirmed or excluded.confirmed
      where telegram_senders.username is distinct from coalesce(excluded.username, telegram_senders.username) or (excluded.confirmed and not telegram_senders.confirmed);
    select id into v_sender from telegram_senders where org_id = c.org_id and telegram_id = v_tg;
  end if;
  insert into telegram_messages (org_id, chat, message_id, sent_at, sender, reply_to, text, media, file_name, mime, stored_path, sha256, lat, lon, source)
  values (c.org_id, c.id, (m->>'id')::bigint, (m->>'at')::timestamptz, v_sender, (m->>'reply_to')::bigint, nullif(m->>'text', ''), m->>'media', m->>'file_name', m->>'mime', m->>'path', m->>'sha',
          (m->>'lat')::numeric, (m->>'lon')::numeric, 'bot')
  on conflict (chat, message_id) do update                           -- edited in Telegram: keep both, and read it again
    set edits = coalesce(telegram_messages.edits, '[]') || jsonb_build_array(jsonb_build_object('at', now(), 'text', excluded.text)), read_at = null
    where excluded.text is distinct from coalesce(telegram_messages.edits -> -1 ->> 'text', telegram_messages.text)
  returning id into v_id;
  return v_id;
end $$;

-- ───────────── reading by the local AI ─────────────
alter table ai_jobs drop constraint ai_jobs_kind_check, add constraint ai_jobs_kind_check check (kind in ('chat','read_doc','read_email','read_telegram'));

-- Conversations can be searched like documents, by the same people who may read them
alter table document_chunks add column telegram_id bigint references telegram_messages on delete cascade,      -- the first message of the conversation
  drop constraint document_chunks_source_kind_check, add constraint document_chunks_source_kind_check check (source_kind in ('document','email','load_note','telegram')),
  drop constraint document_chunks_source_chk, add constraint document_chunks_source_chk check (
    num_nonnulls(document_id, email_id, load_event_id, telegram_id) = 1
    and case source_kind when 'document' then document_id when 'email' then email_id when 'load_note' then load_event_id else telegram_id end is not null);
create unique index document_chunks_telegram_seq on document_chunks (telegram_id, seq) where telegram_id is not null;
create policy document_chunks_read_telegram on document_chunks for select using (telegram_id is not null and telegram_id in (select id from telegram_messages));
create policy document_chunks_insert_telegram on document_chunks for insert with check (
  org_id = (select app.org_id()) and current_setting('app.worker', true) = '1' and telegram_id is not null and telegram_id in (select id from telegram_messages));

-- Approving a fact about a load also writes it on the load's history, once. Kind 'system': drivers see notes on their loads, this is for the office.
create or replace function app.telegram_fact_reviewed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> old.status then new.reviewed_by := app.uid(); new.reviewed_at := now(); end if;
  if new.status = 'approved' and old.status <> 'approved' and new.load_id is not null then
    insert into load_events (org_id, load_id, ts, kind, body, source, user_id) values (new.org_id, new.load_id, new.happened_at, 'system', left(new.summary, 900) || ' (from Telegram)', 'telegram', app.uid());
  end if;
  return new;
end $$;
create trigger telegram_facts_reviewed before update on telegram_facts for each row execute function app.telegram_fact_reviewed();

-- Something serious in a connected group, just now: dispatch hears it at once, marked as not checked.
create or replace function app.telegram_fact_found() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind in ('breakdown','accident','delay') and new.happened_at > now() - interval '3 hours' then
    perform app.notify(new.org_id, '{dispatch.edit}', 'telegram', case new.kind when 'breakdown' then 'Breakdown' when 'accident' then 'Accident' else 'Delay' end || ' in the Telegram group (found by AI, not checked)',
      concat_ws(' · ', 'Truck ' || (select unit_no from trucks where id = new.truck_id), (select full_name from people where id = new.person_id), left(new.summary, 200)), '/telegram', 'warn', 'tgfact:' || new.id);
  end if;
  return null;
end $$;
create trigger telegram_facts_found after insert on telegram_facts for each row execute function app.telegram_fact_found();
create trigger telegram_facts_live after insert or update on telegram_facts for each row execute function app.live_notify('telegram');

revoke execute on all functions in schema app from public;
grant execute on function app.telegram_group_added(bigint, text, bigint), app.telegram_group_org(bigint), app.telegram_group_left(bigint), app.telegram_group_moved(bigint, bigint), app.telegram_group_message(bigint, jsonb) to abn_app;
