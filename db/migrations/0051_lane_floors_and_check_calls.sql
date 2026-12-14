-- Lane rate-floor guardrails + structured dispatch check calls (Phase 4 §11.8 & Phase 5).
--   1. lane_floors: org-scoped minimum rate/mile or flat rate by origin_state -> dest_state (+ optional equipment).
--   2. app.lane_floor_check(): checks a proposed rate against matching lane_floors (exact lane, or wildcard state '*').
--   3. load_events.kind: allow 'check_call' for structured dispatcher check calls (location, temp, ETA, note).
set client_min_messages = warning;

create table lane_floors (
  id                     bigint generated always as identity primary key,
  org_id                 bigint not null references orgs default app.org_id(),
  origin_state           text not null,
  dest_state             text not null,
  equipment              text,                      -- optional: 'Reefer 53', 'Dry van', etc.; null = any
  min_rate_per_mile_cents bigint check (min_rate_per_mile_cents >= 0),
  min_flat_cents         bigint check (min_flat_cents >= 0),
  active                 boolean not null default true,
  notes                  text,
  created_at             timestamptz not null default now(),
  created_by             bigint references users default app.uid(),
  updated_at             timestamptz,
  updated_by             bigint,
  check (min_rate_per_mile_cents is not null or min_flat_cents is not null)
);
create index lane_floors_lookup on lane_floors (org_id, origin_state, dest_state) where active;
select app.secure('lane_floors', '{dispatch.view,finance.view}', '{dispatch.edit,finance.edit}');
grant select, insert, update, delete on lane_floors to abn_app;
create trigger lane_floors_audit after insert or update or delete on lane_floors for each row execute function app.audit();

create or replace function app.normalize_lane_floor() returns trigger language plpgsql as $$
begin
  new.origin_state := upper(trim(new.origin_state));
  new.dest_state := upper(trim(new.dest_state));
  if new.origin_state !~ '^([A-Z]{2}|\*)$' or new.dest_state !~ '^([A-Z]{2}|\*)$' then
    raise exception 'Origin and destination states must be 2-letter codes (or * for any)';
  end if;
  new.equipment := nullif(trim(coalesce(new.equipment, '')), '');
  return new;
end $$;
create trigger lane_floors_norm before insert or update on lane_floors for each row execute function app.normalize_lane_floor();

create or replace function app.lane_floor_check(
  p_origin_state text,
  p_dest_state   text,
  p_miles        numeric,
  p_rate_cents   bigint,
  p_equipment    text default null
) returns table (
  floor_id                bigint,
  origin_state            text,
  dest_state              text,
  equipment               text,
  min_rate_per_mile_cents bigint,
  min_flat_cents          bigint,
  required_cents          bigint,
  short_cents             bigint,
  passes                  boolean
) language plpgsql stable set search_path = public as $$
declare
  f lane_floors;
  req bigint;
  o text := upper(trim(coalesce(p_origin_state, '')));
  d text := upper(trim(coalesce(p_dest_state, '')));
  eq text := nullif(trim(coalesce(p_equipment, '')), '');
begin
  if coalesce(p_rate_cents, 0) <= 0 or o = '' or d = '' then return; end if;
  select * into f
    from lane_floors lf
   where lf.active
     and lf.origin_state in (o, '*')
     and lf.dest_state in (d, '*')
     and (lf.equipment is null or (eq is not null and lower(lf.equipment) = lower(eq)))
   order by
     (lf.origin_state <> '*') desc,
     (lf.dest_state <> '*') desc,
     (lf.equipment is not null) desc,
     greatest(
       coalesce(lf.min_flat_cents, 0),
       case when coalesce(p_miles, 0) > 0 and lf.min_rate_per_mile_cents is not null
            then round(lf.min_rate_per_mile_cents * p_miles)::bigint else 0 end
     ) desc,
     lf.id
   limit 1;
  if f.id is null then return; end if;
  req := greatest(
    coalesce(f.min_flat_cents, 0),
    case when coalesce(p_miles, 0) > 0 and f.min_rate_per_mile_cents is not null
         then round(f.min_rate_per_mile_cents * p_miles)::bigint else 0 end
  );
  if req <= 0 then return; end if;
  return query select f.id, f.origin_state, f.dest_state, f.equipment,
                      f.min_rate_per_mile_cents, f.min_flat_cents,
                      req, greatest(0, req - p_rate_cents)::bigint,
                      p_rate_cents >= req;
end $$;

-- Allow structured check_call events on load_events
do $$
declare c text;
begin
  select conname into c from pg_constraint
   where conrelid = 'load_events'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) ilike '%kind%status%note%';
  if c is not null then
    execute format('alter table load_events drop constraint %I', c);
  end if;
end $$;
alter table load_events add constraint load_events_kind_check
  check (kind in ('status','note','assign','stop','document','system','check_call'));

revoke execute on all functions in schema app from public;
grant execute on function app.lane_floor_check(text, text, numeric, bigint, text) to abn_app;
