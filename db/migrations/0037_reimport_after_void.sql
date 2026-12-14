-- Importing the corrected file after voiding a bad import. Voided rows stay for the history, but they still counted as "already
-- imported": the corrected rows were skipped as duplicates and were missing from every report. Now each row of a voided batch
-- carries the batch's number in void_key, which is part of the duplicate check, so it no longer blocks anything.
do $$
declare t text; c record;
begin
  foreach t in array '{loads,bank_tx,fuel_tx,eld_miles,toll_tx,fuel_statements,import_batches}'::text[] loop
    execute format('alter table %I add column void_key bigint not null default 0', t);
    if t = 'import_batches' then
      update import_batches set void_key = id where voided_at is not null;
    else
      execute format('update %I x set void_key = b.id from import_batches b where b.id = x.batch_id and b.voided_at is not null', t);
    end if;
    for c in select conname, pg_get_constraintdef(oid) def from pg_constraint where conrelid = t::regclass and contype = 'u' loop
      execute format('alter table %I drop constraint %I, add constraint %I %s', t, c.conname, c.conname, replace(c.def, ')', ', void_key)'));
    end loop;
  end loop;
end $$;

create or replace function app.void_batch_rows() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text; v bigint := case when new.voided_at is null then 0 else new.id end;
begin
  if (new.voided_at is null) = (old.voided_at is null) then return new; end if;
  foreach t in array '{loads,bank_tx,fuel_tx,eld_miles,toll_tx,fuel_statements}'::text[] loop
    execute format('update %I set void_key = $1 where batch_id = $2', t) using v, new.id;
  end loop;
  new.void_key := v;
  return new;
end $$;
create trigger import_batches_void before update of voided_at on import_batches for each row execute function app.void_batch_rows();
revoke execute on all functions in schema app from public;
