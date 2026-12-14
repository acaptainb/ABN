import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Ready to bill" };

type ReadyRow = {
  id: number;
  load_number: string | null;
  trip_id: string | null;
  customer: string;
  pu_date: string | null;
  del_date: string | null;
  revenue_cents: number;
  pod_verified: boolean;
};

export default async function ReadyToBill() {
  const d = await db(async (q, u) => ({
    u,
    rows: await q<ReadyRow>(
      `select l.id, l.load_number, l.trip_id, c.name customer,
              l.pu_date::text, l.del_date::text, l.revenue_cents, l.pod_verified
         from loads l
         join customers c on c.id = l.customer_id
        where l.dispatch_status in ('delivered', 'completed')
          and l.customer_id is not null
          and l.source <> 'relay'
          and not exists (
            select 1
              from invoice_lines il
              join invoices i on i.id = il.invoice_id
             where il.load_id = l.id
               and i.status <> 'void'
          )
        order by l.del_date asc nulls last, l.pu_date asc, l.id asc`,
    ),
  }), "finance.view");

  return (
    <>
      <PageHeader title="Ready to bill" showFilters={false}>
        <Link className="btn" href="/finance/invoices">Invoices</Link>
        {has(d.u, "finance.create", "finance.edit") && (
          <Link className="btn primary" href="/finance/invoices/new">New invoice</Link>
        )}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8, marginBottom: 12 }}>
        <Link href="/finance/invoices">Invoices</Link> / delivered customer loads without an active invoice, oldest delivery first.
      </p>
      <div className="panel">
        {d.rows.length === 0 ? (
          <div className="empty">
            <b>Nothing ready to bill</b>
            All delivered customer loads already have an invoice.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Load</th>
                  <th>Customer</th>
                  <th>Pickup</th>
                  <th>Delivery</th>
                  <th className="num">Rate</th>
                  <th>POD</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono">
                      <Link href={`/dispatch/loads/${r.id}`}>{r.load_number ?? r.trip_id ?? `#${r.id}`}</Link>
                    </td>
                    <td>{r.customer}</td>
                    <td className="small font-mono">{date(r.pu_date)}</td>
                    <td className="small font-mono">{date(r.del_date)}</td>
                    <td className="num font-mono">{moneyExact(Number(r.revenue_cents))}</td>
                    <td>
                      {r.pod_verified ? (
                        <span className="badge ok">POD verified</span>
                      ) : (
                        <span className="badge warn">POD pending</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
