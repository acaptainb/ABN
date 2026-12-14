import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { recordPayment } from "../actions";
import { DepositMatchesPanel } from "./DepositMatchesPanel";

export const metadata = { title: "Payments received" };

export default async function Payments(props: PageProps<"/finance/payments">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => ({
    u,
    rows: await q<{ id: number; received_on: string; customer: string; amount_cents: number; applied: number; method: string | null; reference: string | null }>(
      `select p.id, p.received_on, c.name customer, p.amount_cents, coalesce((select sum(amount_cents) from payment_allocations a where a.payment_id = p.id),0)::bigint applied, p.method, p.reference
         from customer_payments p join customers c on c.id = p.customer_id order by p.received_on desc, p.id desc limit 300`),
    customers: await q<{ id: number; name: string; open: number }>(
      `select c.id, c.name, coalesce(sum(b.balance_cents) filter (where b.status = 'sent'),0)::bigint open
         from customers c left join invoice_balances b on b.customer_id = c.id group by c.id order by 3 desc, c.name`),
  }), "finance.view");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  return (
    <>
      <PageHeader title="Payments received" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}><Link href="/finance/invoices">Invoices</Link> / money in from customers and brokers, applied to their oldest open invoices.</p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      <DepositMatchesPanel canEdit={has(d.u, "finance.create", "finance.edit")} />
      <div className="grid g-wide">
        <div className="panel">
          {d.rows.length === 0 ? <div className="empty"><b>No payments recorded</b>Record a payment here or on an invoice.</div> : (
            <table><thead><tr><th>Received</th><th>Customer</th><th>Method</th><th className="num">Amount</th><th className="num">Unapplied</th></tr></thead>
              <tbody>{d.rows.map((r) => (
                <tr key={r.id}><td className="small">{date(r.received_on)}</td><td>{r.customer}</td><td className="small muted">{[r.method, r.reference].filter(Boolean).join(" · ")}</td>
                  <td className="num">{moneyExact(r.amount_cents)}</td><td className={`num ${r.amount_cents - Number(r.applied) ? "neg" : "faint"}`}>{moneyExact(r.amount_cents - Number(r.applied))}</td></tr>))}</tbody></table>
          )}
        </div>
        {has(d.u, "finance.create", "finance.edit") && (
          <div className="panel">
            <h2>Record a payment</h2>
            <form action={recordPayment} className="stack mt">
              <div className="field"><label htmlFor="pc">Customer</label><select id="pc" name="customer_id" required defaultValue=""><option value="" disabled>Choose…</option>{d.customers.map((c) => <option key={c.id} value={c.id}>{c.name}{Number(c.open) ? ` — owes ${moneyExact(Number(c.open))}` : ""}</option>)}</select></div>
              <div className="field"><label htmlFor="pd">Received on</label><input id="pd" type="date" name="received_on" defaultValue={today} required /></div>
              <div className="field"><label htmlFor="pa">Amount</label><input id="pa" name="amount" inputMode="decimal" required /></div>
              <div className="field"><label htmlFor="pm">Method</label><input id="pm" name="method" placeholder="ACH, check #, factoring" /></div>
              <div className="field"><label htmlFor="pr">Reference</label><input id="pr" name="reference" /></div>
              <button className="primary">Record and apply</button>
            </form>
          </div>
        )}
      </div>
    </>
  );
}
