import { db } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters } from "@/lib/filters";
import { monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { MapView } from "./MapView";

export const metadata = { title: "Map" };

export default async function MapPage(props: PageProps<"/map">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q) => ({
    entities: await entitiesQ(q),
    trucks: await q<{ id: number; unit_no: string; short_name: string; net_cents: number | null; gps_device_id: string | null; lat: number | null; lon: number | null; ts: Date | null; speed_mph: number | null }>(
      `select t.id, t.unit_no, e.short_name, p.truck_net_cents - coalesce(p.overhead_share_cents,0) net_cents, t.gps_device_id,
              lp.lat, lp.lon, lp.ts, lp.speed_mph
         from trucks t join entities e on e.id = t.entity_id
         left join truck_month_pnl_alloc p on p.truck_id = t.id and p.month = $1
         left join truck_last_position lp on lp.truck_id = t.id
        where t.active and ${entityCond("t.entity_id", 2)} order by t.unit_no`, [f.month, f.entityId]),
    fills: await q<{ id: number; lat: number; lon: number; unit_no: string | null; ts: Date; merchant: string | null; gallons: number | null; amount_cents: number; product: string; flagged: boolean }>(
      `select f.id, f.lat, f.lon, t.unit_no, f.ts, f.merchant, f.gallons, f.amount_cents, f.product,
              exists (select 1 from alerts a where a.evidence->'fuel_tx_ids' @> to_jsonb(f.id)) flagged
         from fuel_tx f left join trucks t on t.id = f.truck_id
        where f.lat is not null and f.ts >= $1::date and f.ts < ($2::date + 1) and ($3::bigint is null or t.entity_id = $3)
        limit 5000`, [f.month, f.monthEnd, f.entityId]),
  }), "fleet.view", "dispatch.view");
  const gpsConnected = d.trucks.some((t) => t.lat != null);
  return (
    <>
      <PageHeader title={`Map · ${monthLabel(f.month)}`} entities={d.entities} />
      <MapView
        trucks={d.trucks.map((t) => ({ ...t, ts: t.ts ? t.ts.toISOString() : null }))}
        fills={d.fills.map((x) => ({ ...x, ts: x.ts.toISOString() }))}
        gpsConnected={gpsConnected}
        gpsConfigured={Boolean(process.env.GPS_INGEST_TOKEN)}
      />
    </>
  );
}
