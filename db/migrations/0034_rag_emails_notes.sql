-- Extend hybrid RAG passage indexing from documents to parsed emails and dispatch/driver load notes.
-- Row-level security delegates visibility to email_messages (dispatch/finance only) and load_events (same as loads).
set client_min_messages = warning;

alter table document_chunks
  alter column document_id drop not null,
  add column source_kind text not null default 'document' check (source_kind in ('document', 'email', 'load_note')),
  add column email_id bigint references email_messages(id) on delete cascade,
  add column load_event_id bigint references load_events(id) on delete cascade;

alter table document_chunks add constraint document_chunks_source_chk check (
  (source_kind = 'document' and document_id is not null and email_id is null and load_event_id is null) or
  (source_kind = 'email' and document_id is null and email_id is not null and load_event_id is null) or
  (source_kind = 'load_note' and document_id is null and email_id is null and load_event_id is not null)
);

create unique index document_chunks_email_seq on document_chunks (email_id, seq) where email_id is not null;
create unique index document_chunks_note_seq on document_chunks (load_event_id, seq) where load_event_id is not null;
create index document_chunks_source_kind on document_chunks (org_id, source_kind);

drop policy document_chunks_read on document_chunks;
create policy document_chunks_read on document_chunks for select using (
  (document_id is not null and document_id in (select id from documents)) or
  (email_id is not null and email_id in (select id from email_messages)) or
  (load_event_id is not null and load_event_id in (select id from load_events))
);

drop policy document_chunks_insert on document_chunks;
create policy document_chunks_insert on document_chunks for insert with check (
  org_id = (select app.org_id())
  and current_setting('app.worker', true) = '1'
  and (
    (document_id is not null and document_id in (select id from documents where org_id = (select app.org_id()))) or
    (email_id is not null and email_id in (select id from email_messages where org_id = (select app.org_id()))) or
    (load_event_id is not null and load_event_id in (select id from load_events where org_id = (select app.org_id())))
  )
);

revoke execute on all functions in schema app from public;
