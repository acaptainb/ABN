-- Phase 5: advanced business intelligence.
-- Findings are computed by plain code (statistics + rules, no AI) and stored with their evidence;
-- the local AI may only explain/summarize them (numbers checked). Everything is labeled estimate vs fact.
set client_min_messages = warning;

create table insights (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs default app.org_id(),
  kind        text not null,                -- mpg_drift, card_cluster, off_hours_fuel, expense_spike, truck_cost_high, losing_loads, profit_change, idle_truck, repeat_repair, repair_cost_rising, weekend_spend
  category    text not null check (category in ('fuel','cost','profit','fleet','maintenance')),
  severity    text not null default 'info' check (severity in ('info','warn','high')),
  title       text not null,
  body        text,
  evidence    jsonb not null default '{}',
  amount_cents bigint,                       -- money at stake when it can be measured (estimate unless evidence says otherwise)
  is_estimate boolean not null default true,
  link        text,
  truck_id    bigint references trucks,
  person_id   bigint references people,
  dedupe_key  text not null,
  status      text not null default 'open' check (status in ('open','dismissed','resolved')),
  note        text,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  closed_by   bigint references users, closed_at timestamptz,
  unique (org_id, dedupe_key)
);
create index insights_open on insights (org_id, status, severity);
select app.secure('insights', '{dashboard.view,reports.view,finance.view}', '{dashboard.view,reports.view,finance.edit}');
-- fleet managers see the fleet / maintenance findings too
create policy insights_fleet on insights for select
  using (org_id = (select app.org_id()) and (select app.can('maintenance.view','fleet.manage')) and category in ('fleet','maintenance'));
grant select, insert, update on insights to abn_app;
create trigger insights_live after insert or update on insights for each row execute function app.live_notify('insights');
create trigger insights_same_org before insert or update on insights for each row execute function app.check_org_refs('truck_id:trucks','person_id:people');

-- ───────────── loads with their place in each truck's sequence (truck-days + deadhead) ─────────────
create or replace view load_chain with (security_invoker = true) as
with ends as (
  select l.id load_id, l.truck_id, l.pu_date, coalesce(l.del_date, l.pu_date) del_date, l.loaded_miles, l.revenue_cents,
         (select array[s.lat, s.lon] from load_stops s where s.load_id = l.id and s.lat is not null order by s.seq limit 1) o,
         (select array[s.lat, s.lon] from load_stops s where s.load_id = l.id and s.lat is not null order by s.seq desc limit 1) d
    from valid_loads l where l.truck_id is not null and l.dispatch_status <> 'cancelled'
), chained as (
  select e.*, lag(e.d) over w prev_d, lag(e.del_date) over w prev_del
    from ends e
  window w as (partition by e.truck_id order by e.pu_date, e.load_id)
)
select c.*,
       case when c.prev_d is not null and c.o is not null then round(app.miles(c.prev_d[1], c.prev_d[2], c.o[1], c.o[2]) * 1.18, 0) end deadhead_miles,
       (c.del_date - c.pu_date + 1) truck_days
  from chained c;

-- Per truck, last 30 and 90 days: profit per truck-day, deadhead, utilization, on-time
create or replace function app.truck_performance(p_days int) returns table (
  truck_id bigint, unit_no text, entity_id bigint, loads int, revenue_cents bigint, profit_cents bigint, loaded_miles numeric,
  deadhead_miles numeric, deadhead_pct numeric, busy_days int, utilization_pct numeric, profit_per_day_cents bigint,
  revenue_per_mile_cents bigint, on_time_pct numeric, stops_measured int)
language sql stable as $$
  with lc as (select * from load_chain where pu_date > current_date - p_days and pu_date <= current_date),
  prof as (select lp.truck_id, sum(lp.revenue_cents - lp.pay_cents - lp.expense_cents - lp.fuel_share_cents)::bigint profit
             from load_profit lp where lp.pu_date > current_date - p_days and lp.pu_date <= current_date group by 1),
  busy as (select lc.truck_id, count(distinct gs.day)::int days
             from lc cross join lateral generate_series(lc.pu_date, least(lc.del_date, current_date), interval '1 day') gs(day) group by 1),
  ot as (select l.truck_id, count(*) filter (where s.result in ('on_time','early'))::numeric n_ok, count(s.result)::int n
           from load_stops s join loads l on l.id = s.load_id
          where s.arrived_at > now() - make_interval(days => p_days) group by 1)
  select t.id, t.unit_no, t.entity_id, count(lc.load_id)::int, coalesce(sum(lc.revenue_cents), 0)::bigint, max(prof.profit),
         coalesce(sum(lc.loaded_miles), 0), coalesce(sum(lc.deadhead_miles), 0),
         round(100 * coalesce(sum(lc.deadhead_miles), 0) / nullif(coalesce(sum(lc.deadhead_miles), 0) + coalesce(sum(lc.loaded_miles), 0), 0), 1),
         coalesce(max(busy.days), 0), round(100.0 * coalesce(max(busy.days), 0) / p_days, 1),
         (max(prof.profit) / nullif(max(busy.days), 0))::bigint,
         (sum(lc.revenue_cents) / nullif(sum(lc.loaded_miles) + coalesce(sum(lc.deadhead_miles), 0), 0))::bigint,
         round(100 * max(ot.n_ok) / nullif(max(ot.n), 0), 1), coalesce(max(ot.n), 0)
    from trucks t left join lc on lc.truck_id = t.id left join prof on prof.truck_id = t.id
    left join busy on busy.truck_id = t.id left join ot on ot.truck_id = t.id
   where t.active
   group by t.id, t.unit_no, t.entity_id
$$;

-- ───────────── maintenance forecast (estimate) ─────────────
-- Miles per day from the GPS/ELD odometer over the last 30 days, else from loaded miles (+12% deadhead).
create or replace view truck_miles_per_day with (security_invoker = true) as
select t.id truck_id,
       coalesce(
         (select (max(g.odometer) - min(g.odometer)) / greatest(extract(epoch from max(g.ts) - min(g.ts)) / 86400, 1)
            from gps_positions g where g.truck_id = t.id and g.odometer is not null and g.ts > now() - interval '30 days'
          having max(g.ts) - min(g.ts) > interval '3 days'),
         (select sum(l.loaded_miles) * 1.12 / 30 from loads l where l.truck_id = t.id and l.pu_date > current_date - 30 and l.pu_date <= current_date)
       )::numeric(8,1) miles_per_day,
       case when exists (select 1 from gps_positions g where g.truck_id = t.id and g.odometer is not null and g.ts > now() - interval '3 days')
            then 'gps' else 'loads' end source
  from trucks t where t.active;

create or replace view maintenance_forecast with (security_invoker = true) as
select md.*, mpd.miles_per_day, mpd.source miles_source,
       least(case when md.miles_left is not null and mpd.miles_per_day > 0 then current_date + greatest(floor(md.miles_left / mpd.miles_per_day), 0)::int end,
             md.next_due_on) est_due_on
  from maintenance_due md left join truck_miles_per_day mpd on mpd.truck_id = md.truck_id;

-- How long each kind of repair usually lasts on this fleet (mean days between jobs of the same kind on the same truck)
create or replace view repair_intervals with (security_invoker = true) as
with seq as (
  select r.truck_id, r.kind, r.opened_on, lag(r.opened_on) over (partition by r.truck_id, r.kind order by r.opened_on) prev
    from service_records r where r.kind not in ('oil','pm_a','pm_b','dot_inspection')
)
select kind, count(*) filter (where prev is not null)::int intervals, round(avg(opened_on - prev) filter (where prev is not null), 0) avg_days
  from seq group by kind;

-- ───────────── dispatch assistant ─────────────
-- Ranks trucks for a load: distance to pickup (GPS, else last delivery), conflicts and warnings.
create or replace function app.suggest_trucks(p_load bigint) returns table (
  truck_id bigint, unit_no text, drivers text, person_id bigint, from_where text, from_source text, empty_miles numeric,
  eta_pickup timestamptz, can_make_it boolean, blockers text[], warnings text[], profit_per_day_cents bigint, score numeric)
language plpgsql stable as $$
#variable_conflict use_column
declare l record; pu record;
begin
  select * into l from loads where id = p_load;
  if l.id is null then return; end if;
  select s.lat, s.lon, coalesce(s.appt_end, s.appt_start) appt into pu from load_stops s where s.load_id = p_load and s.kind = 'pickup' order by s.seq limit 1;
  return query
  with cand as (
    select t.id, t.unit_no, t.status,
           (select string_agg(p.full_name, ' & ' order by a.seat) from truck_assignments a join people p on p.id = a.person_id
             where a.truck_id = t.id and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')) drv,
           (select a.person_id from truck_assignments a join people p on p.id = a.person_id
             where a.truck_id = t.id and p.role = 'driver' and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity') order by a.seat limit 1) pid,
           (select array[g.lat, g.lon] from gps_positions g where g.truck_id = t.id and g.ts > now() - interval '6 hours' order by g.ts desc limit 1) gps,
           (select array[s.lat, s.lon]::numeric[] || array[extract(epoch from coalesce(s.departed_at, s.appt_end, s.appt_start))]::numeric[]
              from loads x join load_stops s on s.load_id = x.id
             where x.truck_id = t.id and x.id <> p_load and x.dispatch_status not in ('cancelled') and s.kind = 'delivery' and s.lat is not null
               and x.pu_date <= l.pu_date order by x.pu_date desc, s.seq desc limit 1) lastd,
           (select coalesce(x.dest_city || ', ' || x.dest_state, '') from loads x where x.truck_id = t.id and x.id <> p_load and x.pu_date <= l.pu_date
               and x.dispatch_status <> 'cancelled' order by x.pu_date desc limit 1) last_city,
           array_remove(array[
             case when t.status in ('maintenance','out_of_service') then 'In the shop / out of service' end,
             (select 'Already on load ' || coalesce(x.load_number, x.trip_id) from loads x
               where x.truck_id = t.id and x.id <> p_load and x.dispatch_status in ('assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery')
                 and x.pu_date <= coalesce(l.del_date, l.pu_date) and coalesce(x.del_date, x.pu_date) >= l.pu_date limit 1),
             (select 'No driver assigned on ' || to_char(l.pu_date, 'Mon DD') where not exists (
                select 1 from truck_assignments a where a.truck_id = t.id and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')))
           ], null) blockers,
           array_remove(array[
             (select string_agg(p.full_name || ': CDL expires ' || to_char(p.license_expires, 'Mon DD'), '; ') from truck_assignments a join people p on p.id = a.person_id
               where a.truck_id = t.id and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity') and p.license_expires <= coalesce(l.del_date, l.pu_date)),
             (select string_agg(p.full_name || ': medical card expires ' || to_char(p.medical_card_expires, 'Mon DD'), '; ') from truck_assignments a join people p on p.id = a.person_id
               where a.truck_id = t.id and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity') and p.medical_card_expires <= coalesce(l.del_date, l.pu_date)),
             case when t.registration_expires <= coalesce(l.del_date, l.pu_date) then 'Registration expires ' || to_char(t.registration_expires, 'Mon DD') end,
             case when t.insurance_expires <= coalesce(l.del_date, l.pu_date) then 'Insurance expires ' || to_char(t.insurance_expires, 'Mon DD') end,
             (select 'Maintenance ' || md.status || ': ' || md.title from maintenance_due md where md.truck_id = t.id and md.status = 'overdue' limit 1)
           ], null) warns
      from trucks t where t.active and t.entity_id is not null
  ), pos as (
    select c.*,
           coalesce(c.gps[1], c.lastd[1]) plat, coalesce(c.gps[2], c.lastd[2]) plon,
           case when c.gps is not null then 'gps' when c.lastd is not null then 'last delivery' end src,
           case when c.gps is null and c.lastd is not null then to_timestamp(c.lastd[3]) end free_at
      from cand c
  ), est as (
    select p.*, case when p.plat is not null and pu.lat is not null then round(app.miles(p.plat, p.plon, pu.lat, pu.lon) * 1.18, 0) end mi
      from pos p
  )
  select e.id, e.unit_no, e.drv, e.pid,
         case e.src when 'gps' then 'Live GPS position' when 'last delivery' then 'After delivering in ' || e.last_city else 'Location unknown' end,
         e.src, e.mi,
         case when e.mi is not null then greatest(now(), coalesce(e.free_at, now()))
              + make_interval(secs => (((e.mi / 55.0) + floor(e.mi / 55.0 / 8) * 0.5 + floor(e.mi / 55.0 / 11) * 10) * 3600)::int) end,
         case when e.mi is null or pu.appt is null then null
              else greatest(now(), coalesce(e.free_at, now())) + make_interval(secs => (((e.mi / 55.0) + floor(e.mi / 55.0 / 8) * 0.5 + floor(e.mi / 55.0 / 11) * 10) * 3600)::int) <= pu.appt end,
         e.blockers, e.warns,
         tp.profit_per_day_cents,
         (coalesce(e.mi, 600) + 1000 * cardinality(e.blockers) + 150 * cardinality(e.warns))::numeric
    from est e left join app.truck_performance(90) tp on tp.truck_id = e.id
   order by cardinality(e.blockers), coalesce(e.mi, 600) + 150 * cardinality(e.warns), e.unit_no;
end $$;

grant select on load_chain, truck_miles_per_day, maintenance_forecast, repair_intervals to abn_app;
grant execute on all functions in schema app to abn_app;
revoke execute on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;

-- On-time results for stops recorded before the on-time engine existed
update load_stops s set
  result = case when s.arrived_at > coalesce(s.appt_end, s.appt_start + interval '15 minutes') then 'late'
                when s.appt_start is not null and s.arrived_at < s.appt_start - interval '2 hours' then 'early' else 'on_time' end,
  late_min = greatest(0, ceil(extract(epoch from s.arrived_at - coalesce(s.appt_end, s.appt_start + interval '15 minutes')) / 60))::int
 where s.arrived_at is not null and s.result is null and coalesce(s.appt_end, s.appt_start) is not null;

-- Important new findings reach the owner / managers' bell
create or replace function app.insight_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'open' and new.severity in ('warn','high') and (tg_op = 'INSERT' or old.status <> 'open') then
    perform app.notify(new.org_id, case when new.category in ('fleet','maintenance') then '{dashboard.view,maintenance.view}'::text[] else '{dashboard.view}'::text[] end,
                       'insight', 'Insight: ' || new.title, new.body, '/insights', new.severity, 'insight:' || new.id);
  end if;
  return null;
end $$;
create trigger insights_notify after insert or update of status on insights for each row execute function app.insight_notify();
grant execute on all functions in schema app to abn_app;
revoke execute on function app.notify(bigint, text[], text, text, text, text, text, text, bigint) from abn_app;
revoke execute on function app.seed_org(bigint) from abn_app;
