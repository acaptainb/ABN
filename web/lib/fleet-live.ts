import type { Q } from "./db";

/** One row per active truck: last real GPS fix, what it is doing, its load and next stop. */
export type LiveTruck = {
  id: number; unit_no: string; short_name: string; net_cents: number | null; gps_device_id: string | null;
  pos_source: string | null; has_stop_fault: boolean; has_unsafe_inspection: boolean;
  lat: number | null; lon: number | null; ts: string | null; speed_mph: number | null; heading: number | null; age_min: number | null;
  state: "moving" | "stopped" | "at_stop" | "silent" | "none";
  drivers: string | null; load_id: number | null; load_number: string | null; dispatch_status: string | null;
  stop_kind: string | null; stop_city: string | null; stop_state: string | null; stop_lat: number | null; stop_lon: number | null;
  stop_eta: string | null; stop_risk: string | null; stop_appt: string | null;
};

export async function liveTrucksQ(q: Q, opts: { month?: string; entityId?: number | null } = {}): Promise<LiveTruck[]> {
  const rows = await q<LiveTruck & { ts: Date | null; stop_eta: Date | null; stop_appt: Date | null }>(
    `select t.id, t.unit_no, e.short_name,
            ${opts.month ? "p.truck_net_cents - coalesce(p.overhead_share_cents,0)" : "null::bigint"} net_cents,
            t.gps_device_id, lp.source pos_source,
            exists (select 1 from truck_faults f where f.truck_id = t.id and f.cleared_at is null and (f.severity = 'stop' or 'stop' = any(f.lamps))) has_stop_fault,
            coalesce((select i.result = 'unsafe' from truck_inspections i where i.truck_id = t.id order by i.done_at desc limit 1), false) has_unsafe_inspection,
            lp.lat::float8 lat, lp.lon::float8 lon, lp.ts, lp.speed_mph::float8 speed_mph, lp.heading::float8 heading,
            floor(extract(epoch from now() - lp.ts) / 60)::int age_min,
            case when lp.ts is null then 'none'
                 when lp.ts < now() - make_interval(mins => app.setting_num(t.org_id, 'gps_silent_minutes', 30)::int) then 'silent'
                 when ns.arrived_at is not null then 'at_stop'
                 when coalesce(lp.speed_mph, 0) >= 5 then 'moving' else 'stopped' end state,
            ts.drivers, ts.active_load_id load_id, ts.load_number, ts.dispatch_status,
            ns.kind stop_kind, ns.city stop_city, ns.state stop_state, ns.lat::float8 stop_lat, ns.lon::float8 stop_lon, ns.eta stop_eta, ns.risk stop_risk,
            coalesce(ns.appt_end, ns.appt_start) stop_appt
       from trucks t join entities e on e.id = t.entity_id
       left join truck_status_now ts on ts.truck_id = t.id
       ${opts.month ? "left join truck_month_pnl_alloc p on p.truck_id = t.id and p.month = $1" : ""}
       left join lateral (
         select source, lat, lon, ts, speed_mph, heading
           from gps_positions
          where truck_id = t.id
          order by (source <> 'phone' and ts >= now() - make_interval(mins => app.setting_num(t.org_id, 'gps_silent_minutes', 30)::int)) desc, ts desc
          limit 1
       ) lp on true
       left join lateral (select kind, city, state, lat, lon, eta, risk, appt_start, appt_end, arrived_at from load_stops
                           where load_id = ts.active_load_id and departed_at is null order by seq limit 1) ns on true
      where t.active ${opts.month ? "and ($2::bigint is null or t.entity_id = $2)" : ""}
      order by t.unit_no`, opts.month ? [opts.month, opts.entityId ?? null] : []);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return rows.map((r) => ({ ...r, ts: iso(r.ts), stop_eta: iso(r.stop_eta), stop_appt: iso(r.stop_appt) }));
}
