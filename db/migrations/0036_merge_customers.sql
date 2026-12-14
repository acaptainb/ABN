-- One broker saved twice under two spellings: select app.merge_customers(keep_id, duplicate_id) moves its loads, invoices, payments and
-- documents to the one you keep, fills in what that one is missing, and archives the duplicate. The duplicate's name keeps working
-- as another spelling: imports and the AI inbox follow customers.merged_into. Needs dispatch.edit and finance.edit.
alter table customers add column merged_into bigint references customers check (merged_into <> id);

create or replace function app.merge_customers(p_keep bigint, p_dup bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_org bigint := app.org_id(); k customers; d customers; r record; n bigint; moved jsonb := '{}';
begin
  if v_org is null or not (app.can('dispatch.edit') and app.can('finance.edit')) then raise exception 'Your role can''t merge customers'; end if;
  if p_keep = p_dup then raise exception 'Choose two different customers'; end if;
  perform 1 from customers where id in (p_keep, p_dup) and org_id = v_org order by id for update;
  select * into k from customers where id = p_keep and org_id = v_org;
  select * into d from customers where id = p_dup and org_id = v_org;
  if k.id is null or d.id is null then raise exception 'Customer not found'; end if;
  if k.merged_into is not null or d.merged_into is not null then raise exception 'One of them is already merged into another customer'; end if;
  if ltrim(regexp_replace(coalesce(k.mc, ''), '\D', '', 'g'), '0') <> ltrim(regexp_replace(coalesce(d.mc, ''), '\D', '', 'g'), '0')
     and regexp_replace(coalesce(k.mc, ''), '\D', '', 'g') <> '' and regexp_replace(coalesce(d.mc, ''), '\D', '', 'g') <> '' then
    raise exception 'They have different MC numbers (% and %), so they are different companies. If one is a typo, fix it first', k.mc, d.mc;
  end if;
  -- every table that points at a customer, also ones added later
  for r in select c.conrelid::regclass::text tbl, a.attname col from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
            where c.contype = 'f' and c.confrelid = 'customers'::regclass and cardinality(c.conkey) = 1 loop
    execute format('update %s set %I = $1 where %I = $2 and org_id = $3', r.tbl, r.col, r.col) using k.id, d.id, v_org;
    get diagnostics n = row_count;
    if n > 0 and r.tbl <> 'customers' then moved := moved || jsonb_build_object(r.tbl, n); end if;
  end loop;
  update customers set mc = coalesce(nullif(k.mc, ''), d.mc), contact_name = coalesce(nullif(k.contact_name, ''), d.contact_name), email = coalesce(nullif(k.email, ''), d.email),
         phone = coalesce(nullif(k.phone, ''), d.phone), address = coalesce(nullif(k.address, ''), d.address), notes = coalesce(nullif(k.notes, ''), d.notes), active = true,
         verified_domains = (select coalesce(array_agg(distinct x), '{}') from unnest(k.verified_domains || d.verified_domains) x) where id = k.id;
  update customers set active = false, merged_into = k.id where id = d.id;
  return moved;
end $$;
revoke execute on all functions in schema app from public;
grant execute on function app.merge_customers(bigint, bigint) to abn_app;
