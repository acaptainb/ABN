import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, money, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Invoices" };

const TONE: Record<string, string> = { draft: "", sent: "info", partial: "med", overdue: "warn", paid: "ok", void: "" };

export default async function Invoices(props: PageProps<"/finance/invoices">) {
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" ? sp.status : "";
  const d = await db(async (q, u) => ({
    u,
    rows: await q<{ invoice_id: number; invoice_number: string; customer: string; issue_date: string; due_date: string; total_cents: number; paid_cents: number; balance_cents: number; display_status: string; days_overdue: number }>(
      `select b.*, c.name customer from invoice_balances b join customers c on c.id = b.customer_id
        where ($1 = '' or b.display_status = $1) order by b.issue_date desc, b.invoice_id desc limit 500`, [status]),
    aging: (await q<{ current: number; d30: number; d60: number; d90: number; d90p: number }>(
      `select coalesce(sum(balance_cents) filter (where days_overdue = 0),0)::bigint current,
              coalesce(sum(balance_cents) filter (where days_overdue between 1 and 30),0)::bigint d30,
              coalesce(sum(balance_cents) filter (where days_overdue between 31 and 60),0)::bigint d60,
              coalesce(sum(balance_cents) filter (where days_overdue between 61 and 90),0)::bigint d90,
              coalesce(sum(balance_cents) filter (where days_overdue > 90),0)::bigint d90p
         from invoice_balances where status = 'sent' and balance_cents > 0`))[0],
    uninvoiced: (await q<{ n: number; c: number }>(
      `select count(*)::int n, coalesce(sum(l.revenue_cents),0)::bigint c from loads l
        where l.dispatch_status in ('delivered','completed') and l.customer_id is not null and l.source <> 'relay'
          and not exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void')`))[0],
  }), "finance.view");
  const outstanding = Object.values(d.aging).reduce((a, b) => a + Number(b), 0);
  return (
    <>
      <PageHeader title="Invoices & receivables" showFilters={false}>
        <Link className="btn" href="/finance/payments">Payments received</Link>
        {has(d.u, "finance.create", "finance.edit") && <Link className="btn primary" href="/finance/invoices/new">New invoice</Link>}
      </PageHeader>
      {d.uninvoiced.n > 0 && <Link href="/finance/invoices/new" className="notice" style={{ display: "block", marginBottom: 12 }}>{d.uninvoiced.n} delivered load{d.uninvoiced.n === 1 ? "" : "s"} ({money(Number(d.uninvoiced.c))}) not invoiced yet → create invoices</Link>}
      <section className="grid kpis" style={{ marginBottom: 14 }}>
        <div className="kpi"><div className="label">Outstanding</div><div className="value">{money(outstanding)}</div><div className="sub">owed by customers</div></div>
        <div className="kpi"><div className="label">Not yet due</div><div className="value">{money(Number(d.aging.current))}</div></div>
        <div className="kpi"><div className="label">1–30 days late</div><div className={`value ${Number(d.aging.d30) ? "neg" : ""}`}>{money(Number(d.aging.d30))}</div></div>
        <div className="kpi"><div className="label">31–60 days late</div><div className={`value ${Number(d.aging.d60) ? "neg" : ""}`}>{money(Number(d.aging.d60))}</div></div>
        <div className="kpi"><div className="label">60+ days late</div><div className={`value ${Number(d.aging.d90) + Number(d.aging.d90p) ? "neg" : ""}`}>{money(Number(d.aging.d90) + Number(d.aging.d90p))}</div></div>
      </section>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">{["", "draft", "sent", "partial", "overdue", "paid", "void"].map((x) => <a key={x} href={`/finance/invoices${x ? `?status=${x}` : ""}`} className={status === x ? "on" : ""}>{x || "all"}</a>)}</div>
      </div>
      <div className="panel">
        {d.rows.length === 0 ? <div className="empty"><b>No invoices{status ? ` (${status})` : " yet"}</b>Invoices are made from delivered loads. Amazon Relay pays on its own schedule, so Relay loads aren&apos;t invoiced here.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Invoice</th><th>Customer</th><th>Issued</th><th>Due</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Balance</th><th>Status</th></tr></thead>
            <tbody>{d.rows.map((r) => (
              <tr key={r.invoice_id}>
                <td><Link href={`/finance/invoices/${r.invoice_id}`}><b>{r.invoice_number}</b></Link></td><td>{r.customer}</td>
                <td className="small">{date(r.issue_date)}</td><td className="small">{date(r.due_date)}</td>
                <td className="num">{moneyExact(Number(r.total_cents))}</td><td className="num">{moneyExact(Number(r.paid_cents))}</td>
                <td className="num"><b>{moneyExact(Number(r.balance_cents))}</b></td>
                <td><span className={`badge ${TONE[r.display_status]}`}>{r.display_status}{r.display_status === "overdue" ? ` ${r.days_overdue}d` : ""}</span></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
