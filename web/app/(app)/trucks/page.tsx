import Link from "next/link";
import { db } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters } from "@/lib/filters";
import { monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { TrucksTable, type TruckListRow } from "./TrucksTable";

export const metadata = { title: "Trucks" };

export default async function Trucks(props: PageProps<"/trucks">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q) => ({
    entities: await entitiesQ(q),
    trailers: (await q<{ total: number; expiring: number }>(
      `select count(*)::int total,
              count(*) filter (where exists (
                select 1 from expirations x where x.kind = 'trailer' and x.ref_id = trailers.id and x.expires_on <= current_date + 30
              ))::int expiring
         from trailers where active`,
    ))[0] ?? { total: 0, expiring: 0 },
    rows: await q<TruckListRow>(
      `select t.id, t.unit_no, e.short_name, t.ownership, t.active, s.status, s.active_load_id, s.load_number,
              (select count(*)::int from expirations x where x.kind = 'truck' and x.ref_id = t.id and x.expires_on <= current_date + 30) expiring,
              (select string_agg(p.full_name, ' & ' order by a.seat) from truck_assignments a join people p on p.id = a.person_id
                where a.truck_id = t.id and $2::date between a.start_date and coalesce(a.end_date,'infinity')) people,
              m.gross_cents, m.truck_net_cents, m.overhead_share_cents, m.miles::float8, m.mpg::float8, m.loaded_pct::float8,
              (select array_agg(coalesce(x.truck_net_cents,0) order by g.mm)
                 from generate_series(($1::date - interval '5 months'), $1::date, interval '1 month') g(mm)
                 left join truck_month_pnl x on x.truck_id = t.id and x.month = g.mm::date) trend,
              array_remove(array[
                case when not exists (select 1 from truck_assignments a where a.truck_id = t.id and (a.end_date is null or a.end_date >= current_date)) then 'no driver' end,
                case when not exists (select 1 from fuel_cards c where c.truck_id = t.id and c.status = 'active') then 'no fuel card' end,
                case when t.eld_device_id is null then 'no ELD id' end,
                case when not exists (select 1 from recurring_costs r where r.truck_id = t.id) then 'no recurring costs' end
              ], null) missing
         from trucks t join entities e on e.id = t.entity_id
         left join truck_status_now s on s.truck_id = t.id
         left join truck_month_pnl_alloc m on m.truck_id = t.id and m.month = $1
        where ${entityCond("t.entity_id", 3)} and (t.active or m.truck_id is not null)
        order by t.unit_no`,
      [f.month, f.monthEnd, f.entityId],
    ),
  }), "fleet.view", "dispatch.view");

  const keepQs = new URLSearchParams();
  if (typeof sp.co === "string" && sp.co) keepQs.set("co", sp.co);
  if (typeof sp.m === "string" && sp.m) keepQs.set("m", sp.m);
  const qs = keepQs.toString() ? `?${keepQs}` : "";

  return (
    <>
      <PageHeader title={`Trucks · ${monthLabel(f.month)}`} entities={d.entities}>
        <Link className="btn" href="/admin/trailers">
          Trailers ({d.trailers.total}{d.trailers.expiring ? ` · ${d.trailers.expiring} expiring` : ""})
        </Link>
      </PageHeader>
      <div className="panel">
        <TrucksTable rows={d.rows} qs={qs} />
      </div>
    </>
  );
}
