import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters } from "@/lib/filters";
import { monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { MapView, type MapAlertItem, type MapDetention, type MapDriverMeta, type MapFraudArc, type MapKpis } from "./MapView";
import { liveTrucksQ } from "@/lib/fleet-live";
import { LiveRefresh } from "@/components/Live";

export const metadata = { title: "Map" };

export default async function MapPage(props: PageProps<"/map">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q, u) => {
    const entities = await entitiesQ(q);
    const trucks = await liveTrucksQ(q, { month: f.month, entityId: f.entityId });
    const fills = await q<{ id: number; lat: number; lon: number; unit_no: string | null; ts: Date; merchant: string | null; gallons: number | null; amount_cents: number; product: string; flagged: boolean }>(
      `select f.id, f.lat::float8, f.lon::float8, t.unit_no, f.ts, f.merchant, f.gallons::float8, f.amount_cents, f.product,
              exists (select 1 from alerts a where a.evidence->'fuel_tx_ids' @> to_jsonb(f.id)) flagged
         from fuel_tx f left join trucks t on t.id = f.truck_id
        where f.lat is not null and f.ts >= $1::date and f.ts < ($2::date + 1) and ($3::bigint is null or t.entity_id = $3)
        limit 5000`,
      [f.month, f.monthEnd, f.entityId],
    );
    const loadIds = trucks.map((t) => t.load_id).filter((id): id is number => id != null);
    const polyRows = loadIds.length
      ? await q<{ id: number; route_polyline: string }>(
          "select id, route_polyline from loads where id = any($1) and route_polyline is not null",
          [loadIds],
        )
      : [];

    const canAlerts = has(u, "alerts.view");
    const alertsRaw = canAlerts
      ? await q<{
          id: number;
          rule_code: string;
          severity: string;
          title: string;
          amount_cents: number | null;
          unit_no: string | null;
          truck_id: number | null;
          evidence: Record<string, unknown>;
        }>(
          `select a.id, a.rule_code, a.severity, a.title, a.amount_cents, t.unit_no, a.truck_id, a.evidence
             from alerts a left join trucks t on t.id = a.truck_id
            where a.status = 'open' and ${entityCond("a.entity_id", 1)}
            order by case a.severity when 'high' then 0 when 'med' then 1 else 2 end, abs(coalesce(a.amount_cents,0)) desc
            limit 40`,
          [f.entityId],
        )
      : [];

    const detentions = await q<MapDetention>(
      `select s.id stop_id, l.id load_id, coalesce(l.load_number, l.trip_id) load_number, t.unit_no,
              s.facility, s.city, s.state, s.lat::float8 lat, s.lon::float8 lon,
              floor(extract(epoch from now() - s.arrived_at) / 60)::int dwell_min
         from load_stops s
         join loads l on l.id = s.load_id
         left join trucks t on t.id = l.truck_id
        where s.arrived_at is not null and s.departed_at is null
          and s.lat is not null and s.lon is not null
          and s.arrived_at <= now()
          and ${entityCond("l.entity_id", 1)}
        order by s.arrived_at asc limit 60`,
      [f.entityId],
    );

    const driverRows = await q<MapDriverMeta & { truck_id: number }>(
      `select distinct on (a.truck_id) a.truck_id, p.id person_id, p.full_name, p.phone,
              p.license_expires::text, p.medical_card_expires::text, p.address home
         from truck_assignments a join people p on p.id = a.person_id
        where current_date between a.start_date and coalesce(a.end_date, 'infinity')
        order by a.truck_id, a.seat`,
    );

    const [pnl] = await q<{ gross_cents: number }>(
      `select coalesce(sum(gross_cents),0)::bigint gross_cents from entity_month_pnl where month = $1 and ${entityCond("entity_id", 2)}`,
      [f.month, f.entityId],
    );

    const [onTime] = await q<{ pct: number | null }>(
      `select case when count(*) filter (where s.result is not null) > 0
              then round(100.0 * count(*) filter (where s.result in ('on_time','early')) / count(*) filter (where s.result is not null))::int
              else null end pct
         from load_stops s join loads l on l.id = s.load_id
        where l.pu_date between $1 and $2 and ${entityCond("l.entity_id", 3)}`,
      [f.month, f.monthEnd, f.entityId],
    );

    const [leak] = canAlerts
      ? await q<{ n: number; c: number }>(
          `select count(*)::int n, coalesce(sum(abs(amount_cents)),0)::bigint c from alerts where status = 'open' and ${entityCond("entity_id", 1)}`,
          [f.entityId],
        )
      : [{ n: 0, c: 0 }];

    return { entities, trucks, fills, polyRows, alertsRaw, detentions, driverRows, pnl, onTime, leak };
  }, "fleet.view", "dispatch.view");

  const routePolylines: Record<number, string> = {};
  for (const r of d.polyRows) routePolylines[r.id] = r.route_polyline;

  const fraudArcs: MapFraudArc[] = [];
  const alerts: MapAlertItem[] = d.alertsRaw.map((a) => {
    const evRows = (a.evidence?.rows as Record<string, unknown>[] | undefined) ?? [];
    const r0 = evRows[0];
    let lat: number | null = null;
    let lon: number | null = null;
    if (
      a.rule_code === "F5" &&
      r0 &&
      r0.gps_lat != null &&
      r0.gps_lon != null &&
      r0.fill_lat != null &&
      r0.fill_lon != null
    ) {
      lat = Number(r0.fill_lat);
      lon = Number(r0.fill_lon);
      fraudArcs.push({
        alert_id: a.id,
        unit_no: a.unit_no,
        truck_id: a.truck_id,
        merchant: String(r0.merchant ?? "Fuel Station"),
        distance_mi: Number(a.evidence?.distance_mi ?? 0),
        amount_cents: Math.abs(Number(a.amount_cents ?? r0.amount_cents ?? 0)),
        gps_lat: Number(r0.gps_lat),
        gps_lon: Number(r0.gps_lon),
        fill_lat: Number(r0.fill_lat),
        fill_lon: Number(r0.fill_lon),
        ts: r0.fill_at ? String(r0.fill_at) : null,
      });
    }
    return {
      id: a.id,
      rule_code: a.rule_code,
      severity: a.severity,
      title: a.title,
      amount_cents: a.amount_cents,
      unit_no: a.unit_no,
      truck_id: a.truck_id,
      lat,
      lon,
    };
  });

  const driversByTruck: Record<number, MapDriverMeta> = {};
  for (const r of d.driverRows) {
    driversByTruck[r.truck_id] = {
      person_id: r.person_id,
      full_name: r.full_name,
      phone: r.phone,
      license_expires: r.license_expires,
      medical_card_expires: r.medical_card_expires,
      home: r.home,
    };
  }

  const kpis: MapKpis = {
    gross_cents: Number(d.pnl.gross_cents),
    leak_cents: Number(d.leak.c),
    leak_count: d.leak.n,
    on_time_pct: d.onTime.pct,
    detention_active_count: d.detentions.filter((x) => x.dwell_min >= 120).length,
    detention_total_min: d.detentions.reduce((s, x) => s + x.dwell_min, 0),
  };

  const gpsConnected = d.trucks.some((t) => t.lat != null);
  return (
    <>
      <LiveRefresh topics={["gps", "loads", "alerts"]} wait={4000} />
      <PageHeader title={`Live map · ${monthLabel(f.month)}`} entities={d.entities} />
      <MapView
        demo={process.env.ABN_DEMO === "1"}
        trucks={d.trucks}
        fills={d.fills.map((x) => ({ ...x, ts: x.ts.toISOString() }))}
        gpsConnected={gpsConnected}
        gpsConfigured={Boolean(process.env.GPS_INGEST_TOKEN)}
        fraudArcs={fraudArcs}
        detentions={d.detentions}
        alerts={alerts}
        driversByTruck={driversByTruck}
        routePolylines={routePolylines}
        kpis={kpis}
      />
    </>
  );
}
