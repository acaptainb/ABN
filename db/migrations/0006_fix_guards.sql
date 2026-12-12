-- Per-table guards (plpgsql evaluates every column reference, so one shared function can't name columns of other tables)
create or replace function app.guard_raw() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'loads' then
    if (new.trip_id, new.load_id, new.revenue_cents, new.pu_date, new.del_date, new.raw)
       is distinct from (old.trip_id, old.load_id, old.revenue_cents, old.pu_date, old.del_date, old.raw) then
      raise exception 'Imported load data is immutable; add a correction row instead';
    end if;
  end if;
  return new;
end $$;

create or replace function app.guard_fuel() returns trigger language plpgsql as $$
begin
  if (new.card_last4, new.ts, new.amount_cents, new.gallons, new.raw)
     is distinct from (old.card_last4, old.ts, old.amount_cents, old.gallons, old.raw) then
    raise exception 'Imported fuel data is immutable';
  end if;
  return new;
end $$;

create or replace function app.guard_bank() returns trigger language plpgsql as $$
begin
  if (new.account_id, new.posted_date, new.amount_cents, new.description, new.raw)
     is distinct from (old.account_id, old.posted_date, old.amount_cents, old.description, old.raw) then
    raise exception 'Imported bank data is immutable';
  end if;
  return new;
end $$;

drop trigger fuel_tx_guard on fuel_tx;
create trigger fuel_tx_guard before update on fuel_tx for each row execute function app.guard_fuel();
drop trigger bank_tx_guard on bank_tx;
create trigger bank_tx_guard before update on bank_tx for each row execute function app.guard_bank();

create or replace function app.apply_rules() returns int
language plpgsql as $$
declare n int;
begin
  with m as (
    select t.id, r.id rule_id, r.category_id, r.truck_id, r.entity_id, r.is_personal, a.entity_id acct_entity
      from bank_tx t
      join bank_accounts a on a.id = t.account_id
      cross join lateral (
        select cr.* from category_rules cr
         where cr.active
           and case cr.match_field when 'payee' then coalesce(t.payee, '') else t.description end ilike '%' || cr.pattern || '%'
         order by cr.priority, cr.id limit 1) r
     where t.category_id is null
  )
  update bank_tx t
     set category_id = m.category_id,
         truck_id = coalesce(t.truck_id, m.truck_id),
         entity_id = coalesce(t.entity_id, m.entity_id, m.acct_entity),
         is_personal = t.is_personal or m.is_personal,
         categorized_by = 'rule',
         rule_id = m.rule_id
    from m where m.id = t.id;
  get diagnostics n = row_count;

  update bank_tx t set entity_id = a.entity_id from bank_accounts a
   where a.id = t.account_id and t.entity_id is null and a.entity_id is not null;
  return n;
end $$;
grant execute on all functions in schema app to abn_app;
