-- Speed: permission checks in row-level security run once per query instead of once per row.
-- Wrapping app.can(...) in a scalar subquery makes Postgres evaluate it a single time (an "initplan").
-- Same rules, same security; reports went from ~2 s to tens of ms.
set client_min_messages = warning;

do $$
declare p record; q text; c text; pat text := 'app\.can\((VARIADIC ''[^'']*''::text\[\]|''[^'']*''(, ''[^'']*'')*)\)';
begin
  for p in select schemaname, tablename, policyname, qual, with_check from pg_policies where schemaname = 'public' loop
    q := p.qual; c := p.with_check;
    if q is not null and q ~ 'app\.can\(' and q !~ '\(SELECT app\.can' then
      q := regexp_replace(q, pat, '(SELECT app.can(\1))', 'g');
      execute format('alter policy %I on %I using (%s)', p.policyname, p.tablename, q);
    end if;
    if c is not null and c ~ 'app\.can\(' and c !~ '\(SELECT app\.can' then
      c := regexp_replace(c, pat, '(SELECT app.can(\1))', 'g');
      execute format('alter policy %I on %I with check (%s)', p.policyname, p.tablename, c);
    end if;
  end loop;
end $$;

-- New tables get the fast form directly
create or replace function app.secure(t text, view_perms text[], write_perms text[]) returns void
language plpgsql as $$
begin
  execute format('alter table %I enable row level security', t);
  execute format('alter table %I force row level security', t);
  execute format($p$create policy %I on %I for select using (org_id = (select app.org_id()) and (%L = '{*}' or (select app.can(variadic %L::text[]))))$p$,
                 t || '_read', t, view_perms, view_perms);
  execute format($p$create policy %I on %I for insert with check (org_id = (select app.org_id()) and (select app.can(variadic %L::text[])))$p$,
                 t || '_insert', t, write_perms);
  execute format($p$create policy %I on %I for update using (org_id = (select app.org_id()) and (select app.can(variadic %L::text[]))) with check (org_id = (select app.org_id()))$p$,
                 t || '_update', t, write_perms);
  execute format($p$create policy %I on %I for delete using (org_id = (select app.org_id()) and (select app.can(variadic %L::text[])))$p$,
                 t || '_delete', t, write_perms);
end $$;

-- Indexes for the busiest lookups
create index if not exists loads_pu_date on loads (org_id, pu_date);
create index if not exists loads_customer on loads (customer_id) where customer_id is not null;
create index if not exists truck_assignments_truck_dates on truck_assignments (truck_id, start_date, end_date);
create index if not exists truck_assignments_person on truck_assignments (person_id);
create index if not exists invoice_lines_load on invoice_lines (load_id) where load_id is not null;
create index if not exists invoice_lines_invoice on invoice_lines (invoice_id);
create index if not exists payment_allocations_invoice on payment_allocations (invoice_id);
create index if not exists load_expenses_load on load_expenses (load_id);
create index if not exists load_stops_load on load_stops (load_id, seq);
create index if not exists bank_tx_truck_date on bank_tx (truck_id, posted_date);
create index if not exists bank_tx_date on bank_tx (org_id, posted_date);
create index if not exists fuel_tx_ts on fuel_tx (org_id, ts);
create index if not exists settlement_lines_load on settlement_lines (load_id) where load_id is not null;
create index if not exists documents_load on documents (load_id) where load_id is not null;
analyze;
