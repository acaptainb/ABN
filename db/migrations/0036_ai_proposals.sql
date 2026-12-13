-- Operational AI inbox proposals (invoice_draft, detention_charge) created by background rules for 1-click human approval.
set client_min_messages = warning;

alter table ai_inbox
  drop constraint if exists ai_inbox_source_check,
  drop constraint if exists ai_inbox_kind_check;

alter table ai_inbox
  add constraint ai_inbox_source_check check (source in ('email', 'upload', 'telegram', 'system')),
  add constraint ai_inbox_kind_check check (kind in ('load_draft', 'document', 'payment', 'proposal', 'other'));

create unique index ai_inbox_open_proposal
  on ai_inbox (org_id, proposal_type, ((suggestions->>'load_id')::bigint), coalesce((suggestions->>'stop_id')::bigint, 0))
  where status = 'new' and proposal_type in ('invoice_draft', 'detention_charge');

revoke execute on all functions in schema app from public;
