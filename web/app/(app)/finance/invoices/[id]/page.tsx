import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { date, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { addInvoiceLine, dropInvoiceLine, recordPayment, setInvoiceStatus } from "../../actions";
import { BillingPacketCard } from "./BillingPacketCard";
import { CustomerEmail } from "@/components/CustomerEmail";

export default async function InvoicePage(props: PageProps<"/finance/invoices/[id]">) {
  const { id: raw } = await props.params;
  if (!/^\d{1,15}$/.test(raw)) notFound();
  const id = Number(raw);
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [i] = await q<{ invoice_id: number; invoice_number: string; customer_id: number; customer: string; entity: string; issue_date: string; due_date: string;
      status: string; display_status: string; total_cents: number; paid_cents: number; balance_cents: number; notes: string | null; void_reason: string | null }>(
      `select b.*, c.name customer, e.short_name entity, i.notes, i.void_reason from invoice_balances b join invoices i on i.id = b.invoice_id
         join customers c on c.id = b.customer_id join entities e on e.id = b.entity_id where b.invoice_id = $1`, [id]);
    if (!i) return null;
    return {
      u, i,
      lines: await q<{ id: number; load_id: number | null; description: string; amount_cents: number }>("select id, load_id, description, amount_cents from invoice_lines where invoice_id = $1 order by id", [id]),
      payments: await q<{ received_on: string; method: string | null; reference: string | null; amount_cents: number }>(
        "select p.received_on, p.method, p.reference, a.amount_cents from payment_allocations a join customer_payments p on p.id = a.payment_id where a.invoice_id = $1 order by p.received_on", [id]),
      factoring: (await q<{ status: string; company: string; submitted_on: string; funded_on: string | null }>(
        "select status, company, submitted_on::text, funded_on::text from factoring_items where invoice_id = $1 order by id desc limit 1", [id]))[0] ?? null,
    };
  }, "finance.view");
  if (!d) notFound();
  const { i } = d;
  const canEdit = has(d.u, "finance.edit");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  return (
    <>
      <PageHeader title={`Invoice ${i.invoice_number}`} showFilters={false}>
        <span className="badge" style={{ fontSize: 13, padding: "4px 12px" }}>{i.display_status}</span>
        {d.factoring && (
          <Link className="badge" href="/finance/factoring" style={{ fontSize: 13, padding: "4px 12px" }}>
            Factored: {d.factoring.company} ({d.factoring.status.replace("_", " ")})
          </Link>
        )}
        <Link className="btn" href={`/invoice/${id}`} target="_blank">Print / PDF</Link>
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}><Link href="/finance/invoices">Invoices</Link> / {i.customer} · from {i.entity} · issued {date(i.issue_date)} · due {date(i.due_date)}{i.void_reason ? ` · void: ${i.void_reason}` : ""}</p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      <div className="grid g-wide">
        <div className="panel">
          <h2>Lines</h2>
          <table className="mt"><tbody>
            {d.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.load_id ? <Link href={`/dispatch/loads/${l.load_id}`}>{l.description}</Link> : l.description}</td>
                <td className="num">{moneyExact(l.amount_cents)}</td>
                <td>{canEdit && i.status === "draft" && <form action={dropInvoiceLine.bind(null, id, l.id)}><button className="small danger" aria-label="Remove line">✕</button></form>}</td>
              </tr>))}
            <tr><td><b>Total</b></td><td className="num"><b>{moneyExact(Number(i.total_cents))}</b></td><td /></tr>
            <tr><td className="muted">Paid</td><td className="num">−{moneyExact(Number(i.paid_cents))}</td><td /></tr>
            <tr><td><b>Balance due</b></td><td className="num" style={{ fontSize: 17 }}><b>{moneyExact(Number(i.balance_cents))}</b></td><td /></tr>
          </tbody></table>
          {canEdit && i.status === "draft" && (
            <form action={addInvoiceLine.bind(null, id)} className="row mt">
              <input name="description" placeholder="Extra line (detention, layover, fuel surcharge…)" style={{ flex: 1 }} aria-label="Description" />
              <input name="amount" placeholder="0.00" inputMode="decimal" style={{ width: 100 }} aria-label="Amount" />
              <button className="small">Add line</button>
            </form>
          )}
        </div>
        <div className="stack">
          <BillingPacketCard invoiceId={id} invoiceNumber={i.invoice_number} canEdit={canEdit} />
          {canEdit && i.status === "draft" && (
            <div className="panel">
              <h2>Send</h2>
              <p className="muted small">Print or save as PDF, email it to the customer, then mark it sent. Or save the billing packet above as a Gmail draft.</p>
              <form action={setInvoiceStatus.bind(null, id, "sent")}><button className="primary">Mark as sent</button></form>
            </div>
          )}
          {canEdit && i.status === "sent" && Number(i.balance_cents) > 0 && (
            <div className="panel">
              <h2>Record payment</h2>
              <form action={recordPayment} className="stack mt">
                <input type="hidden" name="customer_id" value={i.customer_id} /><input type="hidden" name="invoice_id" value={id} />
                <div className="row"><input type="date" name="received_on" defaultValue={today} aria-label="Received on" required />
                  <input name="amount" inputMode="decimal" defaultValue={(Number(i.balance_cents) / 100).toFixed(2)} aria-label="Amount" style={{ width: 120 }} required /></div>
                <div className="row"><input name="method" placeholder="ACH, check, factoring…" aria-label="Method" /><input name="reference" placeholder="Reference #" aria-label="Reference" /></div>
                <button className="primary">Record payment</button>
              </form>
              <div style={{ borderTop: "1px solid var(--line)", marginTop: 12, paddingTop: 10 }}>
                <CustomerEmail kind="invoice" id={id} label="Write a payment reminder" />
              </div>
            </div>
          )}
          <div className="panel">
            <h2>Payments</h2>
            {d.payments.length === 0 ? <p className="muted small mt">None yet.</p> : (
              <table className="mt"><tbody>{d.payments.map((p, k) => <tr key={k}><td className="small">{date(p.received_on)}</td><td className="small muted">{[p.method, p.reference].filter(Boolean).join(" · ")}</td><td className="num">{moneyExact(p.amount_cents)}</td></tr>)}</tbody></table>
            )}
          </div>
          {canEdit && i.status !== "void" && (
            <form action={setInvoiceStatus.bind(null, id, "void")} className="row">
              <input name="reason" placeholder="Reason to void" aria-label="Void reason" style={{ flex: 1 }} /><button className="small danger">Void</button>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
