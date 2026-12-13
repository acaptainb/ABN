-- What a load must pay to break even, for the AI inbox and the load form.
--   cost_floor      one row per company, refreshed by the worker with the insights (every 30 minutes)
--   app.rate_check  is this rate above break-even? Says where the miles came from when the paper doesn't give them.
create table cost_floor (
  org_id                bigint primary key references orgs default app.org_id(),
  per_loaded_mile_cents numeric(10,2) not null check (per_loaded_mile_cents > 0),   -- empty miles and driver pay included
  per_total_mile_cents  numeric(10,2) not null check (per_total_mile_cents > 0),    -- for loaded + empty miles
  miles                 numeric not null,
  months                text not null,
  computed_at           timestamptz not null default now()
);
select app.secure('cost_floor', '{dispatch.view,finance.view}', '{finance.edit}');
grant select, insert, update, delete on cost_floor to abn_app;

create or replace function app.rate_check(p_rate_cents bigint, p_miles numeric, p_from_city text, p_from_state text, p_to_city text, p_to_state text)
returns table (miles numeric, miles_from text, rate_per_mile_cents numeric, floor_per_mile_cents numeric, short_cents bigint, covers_costs boolean)
language plpgsql stable set search_path = public as $$
declare fl cost_floor; mi numeric; src text;
begin
  select * into fl from cost_floor;                       -- row security: your company only
  if fl.org_id is null or coalesce(p_rate_cents, 0) <= 0 then return; end if;
  if p_miles > 0 then
    mi := p_miles; src := 'given';
  else
    select percentile_cont(0.5) within group (order by l.loaded_miles), 'past loads' into mi, src from loads l
     where l.loaded_miles > 0 and l.pu_date > current_date - 730 and l.origin_state = upper(p_from_state) and l.dest_state = upper(p_to_state)
       and lower(l.origin_city) = lower(p_from_city) and lower(l.dest_city) = lower(p_to_city);
    if mi is null then
      select round(app.miles(a.lat, a.lon, b.lat, b.lon) * 1.18, 0), 'map distance' into mi, src
        from (select avg(lat) lat, avg(lon) lon from load_stops where lat is not null and lower(city) = lower(p_from_city) and state = upper(p_from_state)) a,
             (select avg(lat) lat, avg(lon) lon from load_stops where lat is not null and lower(city) = lower(p_to_city) and state = upper(p_to_state)) b
       where a.lat is not null and b.lat is not null;
    end if;
    if coalesce(mi, 0) < 1 then return; end if;           -- no honest way to know the miles: say nothing
  end if;
  return query select round(mi, 0), src, round(p_rate_cents / mi, 1), round(fl.per_loaded_mile_cents, 1),
                      greatest(0, round(fl.per_loaded_mile_cents * mi - p_rate_cents))::bigint, p_rate_cents >= fl.per_loaded_mile_cents * mi;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.rate_check(bigint, numeric, text, text, text, text) to abn_app;
