-- Document search by meaning and by words. Documents are cut into passages that keep their page number, so answers can link to the page.
-- Similarity is computed exactly in ingest/chunks.py (no Postgres extension needed, and row security can't hide good matches from an index).
set client_min_messages = warning;

create table document_chunks (
  id bigint generated always as identity primary key,
  org_id bigint not null default app.org_id() references orgs(id),
  document_id bigint not null references documents(id) on delete cascade,
  seq int not null,
  page_no int not null,
  section_title text,
  text text not null,
  tsv tsvector generated always as (to_tsvector('english', coalesce(section_title, '') || ' ' || text)) stored,
  embedding bytea,                     -- 384 little-endian float32, length 1; null = not embedded yet (word search still works)
  model text,
  text_at timestamptz not null,        -- documents.text_extracted_at this was made from
  unique (document_id, seq)
);
create index document_chunks_tsv on document_chunks using gin (tsv);
create index document_chunks_org on document_chunks (org_id, document_id);

-- Whoever can see the document can see its passages: the subquery runs under the reader's own rights on documents,
-- so office permissions and the driver portal's limits apply here without being repeated. Only the worker writes.
alter table document_chunks enable row level security;
alter table document_chunks force row level security;
create policy document_chunks_read on document_chunks for select using (document_id in (select id from documents));
create policy document_chunks_insert on document_chunks for insert with check (
  org_id = (select app.org_id()) and current_setting('app.worker', true) = '1' and document_id in (select id from documents where org_id = (select app.org_id())));
create policy document_chunks_delete on document_chunks for delete using (org_id = (select app.org_id()) and current_setting('app.worker', true) = '1');
grant select, insert, delete on document_chunks to abn_app;
grant usage on sequence document_chunks_id_seq to abn_app;

-- Read PDFs once more: page breaks are now kept in the text.
update documents set text_extracted_at = null where mime = 'application/pdf';

revoke execute on all functions in schema app from public;
