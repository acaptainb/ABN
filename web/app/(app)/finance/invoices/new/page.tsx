import Link from "next/link";
import { db } from "@/lib/auth";
import { date, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { createInvoice } from "../../actions";

export const metadata = { title: "New invoice" };

export default async function NewInvoice(props: PageProps<"/finance/invoices/new">) {
  const sp = await props.searchParams;
  const customer = typeof sp.customer === "string" && sp.customer ? Number(sp.customer) : null;
  const d = await db(async (q) => ({
    customers: await q<{ id: number; name: string; n: number }>(
      `select c.id, c.name, count(l.id)::int n from customers c
         left join loads l on l.customer_id = c.id and l.dispatch_status in ('delivered','completed') and l.source <> 'relay'
          and not exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void')
        where c.active group by c.id order by count(l.id) desc, c.name`),
    loads: customer ? await q<{ id: number; load_number: string | null; trip_id: string | null; pu_date: string; origin_city: string | null; dest_city: string | null; revenue_cents: number; entity: string; dispatch_status: string; docs: number; billable: number }>(
      `select l.id, l.load_number, l.trip_id, l.pu_date, l.origin_city, l.dest_city, l.revenue_cents, e.short_name entity, l.dispatch_status,
              (select count(*)::int from documents d where d.load_id = l.id and d.doc_type in ('pod','bol')) docs,
              coalesce((select sum(amount_cents) from load_expenses x where x.load_id = l.id and x.billable), 0)::bigint billable
         from loads l join entities e on e.id = l.entity_id
        where l.customer_id = $1 and l.dispatch_status in ('delivered','completed') and l.source <> 'relay'
          and not exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void')
        order by l.pu_date`, [customer]) : [],
  }), "finance.create", "finance.edit");
  return (
    <>
      <PageHeader title="New invoice" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}><Link href="/finance/invoices">Invoices</Link> / pick a customer, tick delivered loads, create a draft.</p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      <div className="panel" style={{ marginBottom: 14 }}>
        <form className="row">
          <select name="customer" defaultValue={customer ?? ""} aria-label="Customer" required>
            <option value="" disabled>Choose customer…</option>
            {d.customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.n ? ` — ${c.n} to invoice` : ""}</option>)}
          </select>
          <button>Show loads</button>
        </form>
      </div>
      {customer && (
        <form action={createInvoice} className="panel">
          <input type="hidden" name="customer_id" value={customer} />
          {d.loads.length === 0 ? <div className="empty"><b>Nothing to invoice</b>No delivered loads for this customer without an invoice.</div> : (
            <>
              <table>
                <thead><tr><th /><th>Load</th><th>Pickup</th><th>Route</th><th>Company</th><th>POD/BOL</th><th className="num">Rate</th><th className="num">+ Billable extras</th></tr></thead>
                <tbody>{d.loads.map((l) => (
                  <tr key={l.id}>
                    <td><input type="checkbox" name="load_id" value={l.id} defaultChecked aria-label={`Include load ${l.load_number ?? l.trip_id}`} /></td>
                    <td><Link href={`/dispatch/loads/${l.id}`}>{l.load_number ?? l.trip_id}</Link></td><td className="small">{date(l.pu_date)}</td>
                    <td>{l.origin_city} → {l.dest_city}</td><td className="muted">{l.entity}</td>
                    <td>{l.docs ? <span className="badge ok">attached</span> : <span className="badge warn">missing</span>}</td>
                    <td className="num">{moneyExact(l.revenue_cents)}</td><td className="num">{Number(l.billable) ? moneyExact(Number(l.billable)) : ""}</td>
                  </tr>))}</tbody>
              </table>
              <div className="row mt"><button className="primary">Create draft invoice</button><span className="small muted">Loads from different companies (LLCs) need separate invoices.</span></div>
            </>
          )}
        </form>
      )}
    </>
  );
}
