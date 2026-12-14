import Link from "next/link";
import { db, has } from "@/lib/auth";
import { money } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { InvoicesTable, type InvoiceRow } from "./InvoicesTable";

export const metadata = { title: "Invoices" };

export default async function Invoices(props: PageProps<"/finance/invoices">) {
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" ? sp.status : "";
  const d = await db(async (q, u) => ({
    u,
    rows: await q<InvoiceRow>(
      `select b.invoice_id, b.invoice_number, c.name customer, b.issue_date::text, b.due_date::text,
              b.total_cents, b.paid_cents, b.balance_cents, b.display_status, b.days_overdue
         from invoice_balances b join customers c on c.id = b.customer_id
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
        <Link className="btn" href="/finance/ready">Ready to bill</Link>
        <Link className="btn" href="/finance/payments">Payments received</Link>
        {has(d.u, "finance.create", "finance.edit") && <Link className="btn primary" href="/finance/invoices/new">New invoice</Link>}
      </PageHeader>
      {d.uninvoiced.n > 0 && (
        <Link href="/finance/ready" className="notice" style={{ display: "block", marginBottom: 12 }}>
          <b className="font-mono">{d.uninvoiced.n}</b> delivered load{d.uninvoiced.n === 1 ? "" : "s"} ({money(Number(d.uninvoiced.c))}) not invoiced yet → ready to bill
        </Link>
      )}
      <section className="grid kpis" style={{ marginBottom: 12 }}>
        <div className="kpi"><div className="label">Outstanding</div><div className="value">{money(outstanding)}</div><div className="sub">owed by customers</div></div>
        <div className="kpi"><div className="label">Not yet due</div><div className="value">{money(Number(d.aging.current))}</div></div>
        <div className="kpi"><div className="label">1–30 days late</div><div className={`value ${Number(d.aging.d30) ? "neg" : ""}`}>{money(Number(d.aging.d30))}</div></div>
        <div className="kpi"><div className="label">31–60 days late</div><div className={`value ${Number(d.aging.d60) ? "neg" : ""}`}>{money(Number(d.aging.d60))}</div></div>
        <div className="kpi"><div className="label">60+ days late</div><div className={`value ${Number(d.aging.d90) + Number(d.aging.d90p) ? "neg" : ""}`}>{money(Number(d.aging.d90) + Number(d.aging.d90p))}</div></div>
      </section>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">
          {["", "draft", "sent", "partial", "overdue", "paid", "void"].map((x) => (
            <Link key={x} href={`/finance/invoices${x ? `?status=${x}` : ""}`} className={status === x ? "on" : ""}>{x || "all"}</Link>
          ))}
        </div>
      </div>
      <div className="panel">
        <InvoicesTable rows={d.rows} status={status} />
      </div>
    </>
  );
}
