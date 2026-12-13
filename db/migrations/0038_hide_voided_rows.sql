-- Rows of a voided import disappear everywhere at once. Many pages and fraud rules read loads, fuel, bank, tolls and miles directly and
-- still counted them. The database now hides them from the app and from ABN AI; they stay in the table (and in the audit log).
do $$
declare t text;
begin
  foreach t in array '{loads,bank_tx,fuel_tx,eld_miles,toll_tx,fuel_statements}'::text[] loop
    execute format('create policy %I on %I as restrictive for select using (void_key = 0)', t || '_not_void', t);
  end loop;
end $$;

-- The on-time engine and reminders run outside those rules: a voided load that was still open is taken off the board.
create or replace function app.void_batch_rows() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text; v bigint := case when new.voided_at is null then 0 else new.id end;
begin
  if (new.voided_at is null) = (old.voided_at is null) then return new; end if;
  if v <> 0 and exists (select 1 from invoice_lines x join invoices i on i.id = x.invoice_id join loads l on l.id = x.load_id where l.batch_id = new.id and i.status <> 'void') then
    raise exception 'Some loads of this import are on an invoice. Void that invoice first';
  end if;
  if v <> 0 and exists (select 1 from settlement_lines x join settlements s on s.id = x.settlement_id join loads l on l.id = x.load_id where l.batch_id = new.id and s.status in ('approved','paid')) then
    raise exception 'Some loads of this import are on an approved settlement. Void that settlement first';
  end if;
  if v <> 0 then
    update loads set dispatch_status = 'cancelled' where batch_id = new.id and dispatch_status not in ('completed','cancelled');
  end if;
  foreach t in array '{loads,bank_tx,fuel_tx,eld_miles,toll_tx,fuel_statements}'::text[] loop
    execute format('update %I set void_key = $1 where batch_id = $2', t) using v, new.id;
  end loop;
  new.void_key := v;
  return new;
end $$;
update loads l set dispatch_status = 'cancelled' where void_key <> 0 and dispatch_status not in ('completed','cancelled');
revoke execute on all functions in schema app from public;
