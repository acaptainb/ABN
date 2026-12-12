import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, moneyExact } from "@/lib/format";
import { STATUSES, STATUS_LABEL, statusTone, type LoadStatus } from "@/lib/dispatch";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Loads" };

export default async function Loads(props: PageProps<"/dispatch/loads">) {
  const sp = await props.searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const status = str("status"), q = str("q"), from = str("from"), to = str("to");
  const page = Math.max(1, Number(str("page")) || 1);
  const PER = 100;
  const d = await db(async (qq, u) => ({
    u,
    rows: await qq<{ id: number; load_number: string | null; trip_id: string | null; source: string; dispatch_status: LoadStatus; pu_date: string; del_date: string | null;
      origin_city: string | null; origin_state: string | null; dest_city: string | null; dest_state: string | null; customer: string | null;
      unit_no: string | null; driver: string | null; revenue_cents: number; docs: number }>(
      `select l.id, l.load_number, l.trip_id, l.source, l.dispatch_status, l.pu_date, l.del_date, l.origin_city, l.origin_state, l.dest_city, l.dest_state,
              c.name customer, t.unit_no, p.full_name driver, l.revenue_cents, coalesce(dc.n, 0) docs
         from loads l left join customers c on c.id = l.customer_id left join trucks t on t.id = l.truck_id left join people p on p.id = l.person_id
         left join (select load_id, count(*)::int n from documents where load_id is not null group by 1) dc on dc.load_id = l.id
        where ($1 = '' or l.dispatch_status = $1)
          and ($2 = '' or coalesce(l.load_number, l.trip_id) ilike '%' || $2 || '%' or c.name ilike '%' || $2 || '%' or t.unit_no ilike $2 || '%' or p.full_name ilike '%' || $2 || '%' or l.reference_numbers ilike '%' || $2 || '%')
          and ($3 = '' or l.pu_date >= $3::date) and ($4 = '' or l.pu_date <= $4::date)
        order by l.pu_date desc, l.id desc limit ${PER + 1} offset ${(page - 1) * PER}`, [status, q, from, to]),
  }), "dispatch.view", "finance.view");
  return (
    <>
      <PageHeader title="Loads" showFilters={false}>
        {has(d.u, "dispatch.create") && <Link className="btn primary" href="/dispatch/loads/new">New load</Link>}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}><Link href="/dispatch">Dispatch</Link> / every load, entered or imported — permanent history.</p>
      <form className="row" style={{ marginBottom: 12 }}>
        <input name="q" placeholder="Load #, customer, truck, driver, reference" defaultValue={q} style={{ flex: 1, minWidth: 220 }} />
        <select name="status" defaultValue={status}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select>
        <input type="date" name="from" defaultValue={from} aria-label="Pickup from" /><input type="date" name="to" defaultValue={to} aria-label="Pickup to" />
        <button className="small">Filter</button>
      </form>
      <div className="panel">
        {d.rows.length === 0 ? <div className="empty"><b>No loads{q || status ? " match" : " yet"}</b>Create one from Dispatch, or import Relay trips.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Load</th><th>Status</th><th>Pickup</th><th>Route</th><th>Customer</th><th>Truck / driver</th><th className="num">Rate</th><th className="num">Docs</th></tr></thead>
            <tbody>{d.rows.slice(0, PER).map((l) => (
              <tr key={l.id}>
                <td><Link href={`/dispatch/loads/${l.id}`}><b>{l.load_number ?? l.trip_id}</b></Link> {l.source !== "dispatch" && <span className="faint small">{l.source}</span>}</td>
                <td><span className={`badge ${statusTone(l.dispatch_status)}`}>{STATUS_LABEL[l.dispatch_status]}</span></td>
                <td className="small">{date(l.pu_date)}</td>
                <td>{l.origin_city}{l.origin_state ? `, ${l.origin_state}` : ""} → {l.dest_city}{l.dest_state ? `, ${l.dest_state}` : ""}</td>
                <td className="muted">{l.customer ?? "—"}</td>
                <td className="small">{l.unit_no ?? <span className="neg">—</span>} · {l.driver ?? <span className="neg">—</span>}</td>
                <td className="num">{moneyExact(l.revenue_cents)}</td>
                <td className="num">{l.docs || ""}</td>
              </tr>))}</tbody>
          </table></div>
        )}
        {(page > 1 || d.rows.length > PER) && (
          <div className="row mt">
            {page > 1 && <Link className="btn small" href={`/dispatch/loads?${new URLSearchParams({ ...(status && { status }), ...(q && { q }), ...(from && { from }), ...(to && { to }), page: String(page - 1) })}`}>← Newer</Link>}
            <span className="muted small">Page {page}</span>
            {d.rows.length > PER && <Link className="btn small" href={`/dispatch/loads?${new URLSearchParams({ ...(status && { status }), ...(q && { q }), ...(from && { from }), ...(to && { to }), page: String(page + 1) })}`}>Older →</Link>}
          </div>
        )}
      </div>
    </>
  );
}
