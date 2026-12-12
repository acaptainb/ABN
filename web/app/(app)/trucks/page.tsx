import Link from "next/link";
import { db } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, num, monthLabel, signClass } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { Sparkline } from "@/components/charts";
import { TruckStatus } from "@/components/TruckStatus";

export const metadata = { title: "Trucks" };

export default async function Trucks(props: PageProps<"/trucks">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q) => ({
    entities: await entitiesQ(q),
    rows: await q<{
      id: number; unit_no: string; short_name: string; ownership: string; active: boolean; people: string | null; status: string | null; active_load_id: number | null; load_number: string | null; expiring: number;
      gross_cents: number | null; truck_net_cents: number | null; overhead_share_cents: number | null; miles: number | null;
      mpg: number | null; loaded_pct: number | null; trend: number[] | null; missing: string[];
    }>(
      `select t.id, t.unit_no, e.short_name, t.ownership, t.active, s.status, s.active_load_id, s.load_number,
              (select count(*)::int from expirations x where x.kind = 'truck' and x.ref_id = t.id and x.expires_on <= current_date + 30) expiring,
              (select string_agg(p.full_name, ' & ' order by a.seat) from truck_assignments a join people p on p.id = a.person_id
                where a.truck_id = t.id and $2::date between a.start_date and coalesce(a.end_date,'infinity')) people,
              m.gross_cents, m.truck_net_cents, m.overhead_share_cents, m.miles, m.mpg, m.loaded_pct,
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
  return (
    <>
      <PageHeader title={`Trucks · ${monthLabel(f.month)}`} entities={d.entities} />
      <div className="panel">
        {d.rows.length === 0 ? (
          <div className="empty"><b>No trucks yet</b><Link href="/admin/trucks/new">Add your first truck</Link> — unit number, company, ownership and tank size.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Unit</th><th>Status</th><th>Co.</th><th>Type</th><th>On the truck</th><th className="num">Miles</th><th className="num">Revenue</th>
                <th className="num">Net (after overhead)</th><th className="num">MPG</th><th className="num">Loaded %</th><th>6-month net</th><th>Setup</th></tr></thead>
              <tbody>
                {d.rows.map((t) => {
                  const net = t.truck_net_cents == null ? 0 : t.truck_net_cents - (t.overhead_share_cents ?? 0);
                  return (
                    <tr key={t.id}>
                      <td><Link href={href(`/trucks/${t.id}`, sp)}><b>{t.unit_no}</b></Link></td>
                      <td><TruckStatus s={t.status} load={t.load_number} loadId={t.active_load_id} /></td>
                      <td className="muted">{t.short_name}</td>
                      <td className="muted small">{t.ownership === "owner_op" ? "Owner-op" : "Company"}</td>
                      <td>{t.people ?? <span className="neg small">nobody assigned</span>}</td>
                      <td className="num">{num(t.miles)}</td>
                      <td className="num">{money(t.gross_cents ?? 0)}</td>
                      <td className={`num ${signClass(net)}`}>{money(net, { sign: true })}</td>
                      <td className="num">{t.mpg ?? "—"}</td>
                      <td className="num">{t.loaded_pct != null ? `${t.loaded_pct}%` : "—"}</td>
                      <td><Sparkline values={t.trend ?? []} /></td>
                      <td>{t.expiring > 0 && <span className="badge warn" style={{ marginRight: 4 }}>{t.expiring} expiring</span>}{t.missing.length ? t.missing.map((m) => <span key={m} className="badge warn" style={{ marginRight: 4 }}>{m}</span>) : <span className="badge ok">complete</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
