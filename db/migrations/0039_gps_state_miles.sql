-- Miles by state from GPS, for IFTA (ingest/state_miles.py, background worker). One row per truck, day and state.
-- In the IFTA views these fill only the days an ELD import doesn't cover, so nothing is counted twice. New last column: gps_miles,
-- the part of `miles` that comes from GPS. State 'ZZ' = outside the 48 states and DC.
create table gps_state_miles (
  org_id    bigint not null references orgs,
  truck_id  bigint not null references trucks on delete cascade,
  day       date not null,                          -- company time zone
  state     text not null check (length(state) = 2),
  miles     numeric(9,2) not null check (miles >= 0),
  gap_miles numeric(9,2) not null default 0,        -- part of it driven while the signal was lost: a straight line was assumed
  primary key (truck_id, day, state)
);
create index gps_state_miles_org_day on gps_state_miles (org_id, day);
create table gps_state_progress (org_id bigint primary key references orgs on delete cascade, last_id bigint not null default 0);
select app.secure('gps_state_miles', '{fleet.view,finance.view}', '{}');
alter table gps_state_progress enable row level security;
alter table gps_state_progress force row level security;
create policy gps_state_progress_read on gps_state_progress for select using (org_id = (select app.org_id()));
grant select on gps_state_miles, gps_state_progress to abn_app;
grant select on gps_state_miles to abn_ai;

-- p_rows: [{"state","miles","gap"}] replaces that truck's day
create or replace function app.save_gps_miles(p_truck bigint, p_day date, p_rows jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_org bigint := app.org_id();
begin
  if v_org is null or current_setting('app.worker', true) is distinct from '1' then raise exception 'Only the background worker saves GPS miles'; end if;
  if not exists (select 1 from trucks where id = p_truck and org_id = v_org) then raise exception 'Truck not found'; end if;
  delete from gps_state_miles where truck_id = p_truck and day = p_day;
  insert into gps_state_miles (org_id, truck_id, day, state, miles, gap_miles)
  select v_org, p_truck, p_day, r.state, round(r.miles, 2), round(r.gap, 2) from jsonb_to_recordset(p_rows) r(state text, miles numeric, gap numeric) where r.miles >= 0.005;
end $$;
create or replace function app.save_gps_progress(p_last bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if app.org_id() is null or current_setting('app.worker', true) is distinct from '1' then raise exception 'Only the background worker does this'; end if;
  insert into gps_state_progress values (app.org_id(), p_last) on conflict (org_id) do update set last_id = greatest(gps_state_progress.last_id, excluded.last_id);
end $$;

create or replace view ifta_by_truck with (security_invoker = true) as
with eld as (
  select e.truck_id, e.period_start, e.period_end, upper(e.state) state, e.miles from eld_miles e left join import_batches b on b.id = e.batch_id where b.voided_at is null
), miles as (
  select quarter, truck_id, state, sum(miles) miles, sum(gps) gps from (
    select date_trunc('quarter', period_start)::date quarter, truck_id, state, miles, 0::numeric gps from eld
    union all
    select date_trunc('quarter', g.day)::date, g.truck_id, g.state, g.miles, g.miles from gps_state_miles g
     where not exists (select 1 from eld where eld.truck_id = g.truck_id and g.day between eld.period_start and eld.period_end)
  ) x group by 1, 2, 3
), gallons as (
  select date_trunc('quarter', f.ts at time zone 'America/Chicago')::date quarter, f.truck_id, upper(f.state) state, sum(f.tractor_gal) gallons
    from fuel_tx f left join import_batches b on b.id = f.batch_id
   where f.tractor_gal is not null and f.state is not null and b.voided_at is null group by 1, 2, 3
), keys as (select quarter, truck_id, state from miles union select quarter, truck_id, state from gallons)
select k.quarter, t.entity_id, e.short_name entity, e.usdot, k.truck_id, t.unit_no, k.state, coalesce(m.miles, 0) miles, coalesce(g.gallons, 0) gallons, coalesce(m.gps, 0) gps_miles
  from keys k
  left join miles m on m.quarter = k.quarter and m.state = k.state and m.truck_id = k.truck_id
  left join gallons g on g.quarter = k.quarter and g.state = k.state and g.truck_id is not distinct from k.truck_id
  left join trucks t on t.id = k.truck_id left join entities e on e.id = t.entity_id;
create or replace view ifta_by_entity with (security_invoker = true) as
select quarter, entity_id, entity, usdot, state, sum(miles) miles, sum(gallons) gallons, sum(gps_miles) gps_miles from ifta_by_truck group by 1, 2, 3, 4, 5;
create or replace view ifta_by_state with (security_invoker = true) as
select quarter, state, sum(miles) miles, sum(gallons) gallons, sum(gps_miles) gps_miles from ifta_by_truck group by 1, 2;

revoke execute on all functions in schema app from public;
grant execute on function app.save_gps_miles(bigint, date, jsonb), app.save_gps_progress(bigint) to abn_app;
