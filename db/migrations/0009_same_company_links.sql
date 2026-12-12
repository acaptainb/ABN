-- Links between records must stay inside one company (a truck can't point at another company's LLC, etc.)
set client_min_messages = warning;

create or replace function app.check_org_refs() returns trigger
language plpgsql security definer set search_path = public as $$
declare i int; col text; tbl text; v text; ref_org bigint; me jsonb := to_jsonb(new);
begin
  for i in 0 .. tg_nargs - 1 loop
    col := split_part(tg_argv[i], ':', 1);
    tbl := split_part(tg_argv[i], ':', 2);
    v := me ->> col;
    if v is not null then
      execute format('select org_id from %I where id = $1', tbl) into ref_org using v::bigint;
      if ref_org is distinct from (me ->> 'org_id')::bigint then
        raise exception '% % belongs to another company', tbl, v using errcode = '23503';
      end if;
    end if;
  end loop;
  return new;
end $$;

do $$
declare t record;
begin
  for t in
    select src.relname tbl, string_agg(format('%s:%s', att.attname, dst.relname), ',' order by att.attname) refs
      from pg_constraint con
      join pg_class src on src.oid = con.conrelid
      join pg_class dst on dst.oid = con.confrelid
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[1]
     where con.contype = 'f' and array_length(con.conkey, 1) = 1
       and src.relnamespace = 'public'::regnamespace
       and exists (select 1 from pg_attribute a where a.attrelid = src.oid and a.attname = 'org_id')
       and exists (select 1 from pg_attribute a where a.attrelid = dst.oid and a.attname = 'org_id')
       and dst.relname not in ('orgs') and att.attname <> 'org_id'
     group by src.relname
  loop
    execute format('create trigger %I before insert or update on %I for each row execute function app.check_org_refs(%s)',
                   t.tbl || '_same_org', t.tbl,
                   (select string_agg(quote_literal(x), ',') from unnest(string_to_array(t.refs, ',')) x));
  end loop;
end $$;

-- Owner protection, split per table (plpgsql checks every column name it sees)
drop trigger roles_guard_owner on roles;
drop trigger users_guard_owner on users;
create or replace function app.guard_owner_role() returns trigger language plpgsql as $$
begin
  if old.is_owner and new.is_owner is distinct from true then
    raise exception 'The owner role always keeps full access';
  end if;
  return new;
end $$;
create or replace function app.guard_owner_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from roles r where r.id = old.role_id and r.is_owner)
     and not (new.active and exists (select 1 from roles r where r.id = new.role_id and r.is_owner))
     and not exists (select 1 from users u join roles r on r.id = u.role_id
                      where u.org_id = new.org_id and u.active and r.is_owner and u.id <> new.id) then
    raise exception 'The company needs at least one active owner';
  end if;
  return new;
end $$;
drop function app.guard_owner();
create trigger roles_guard_owner before update on roles for each row execute function app.guard_owner_role();
create trigger users_guard_owner before update on users for each row execute function app.guard_owner_user();
grant execute on all functions in schema app to abn_app;
