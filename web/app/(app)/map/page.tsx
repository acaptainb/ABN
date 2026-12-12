import { db } from "@/lib/auth";
import { entitiesQ } from "@/lib/queries";
import { readFilters } from "@/lib/filters";
import { monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { MapView } from "./MapView";
import { liveTrucksQ } from "@/lib/fleet-live";
import { LiveRefresh } from "@/components/Live";

export const metadata = { title: "Map" };

export default async function MapPage(props: PageProps<"/map">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q) => ({
    entities: await entitiesQ(q),
    trucks: await liveTrucksQ(q, { month: f.month, entityId: f.entityId }),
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
      <LiveRefresh topics={["gps", "loads"]} wait={4000} />
      <PageHeader title={`Live map · fuel for ${monthLabel(f.month)}`} entities={d.entities} />
      <MapView
        demo={process.env.ABN_DEMO === "1"}
        trucks={d.trucks}
        fills={d.fills.map((x) => ({ ...x, ts: x.ts.toISOString() }))}
        gpsConnected={gpsConnected}
        gpsConfigured={Boolean(process.env.GPS_INGEST_TOKEN)}
      />
    </>
  );
}
