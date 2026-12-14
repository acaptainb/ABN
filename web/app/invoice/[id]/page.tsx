import { notFound } from "next/navigation";
import { db } from "@/lib/auth";
import { date, mcNumber, moneyExact } from "@/lib/format";
import { PrintButton } from "../../statement/[id]/PrintButton";

export const metadata = { title: "Invoice" };

export default async function PrintInvoice(props: PageProps<"/invoice/[id]">) {
  const { id } = await props.params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const d = await db(async (q) => {
    const [i] = await q<{ invoice_number: string; issue_date: string; due_date: string; display_status: string; total_cents: number; paid_cents: number; balance_cents: number;
      e_name: string; e_address: string | null; e_phone: string | null; usdot: string | null; mc: string | null; c_name: string; c_address: string | null; c_mc: string | null; notes: string | null }>(
      `select b.*, e.name e_name, e.address e_address, e.phone e_phone, e.usdot, e.mc, c.name c_name, c.address c_address, c.mc c_mc, i.notes
         from invoice_balances b join invoices i on i.id = b.invoice_id join entities e on e.id = b.entity_id join customers c on c.id = b.customer_id where b.invoice_id = $1`, [id]);
    if (!i) return null;
    const [factoring] = await q<{ name: string; remit_to: string | null }>(
      `select c.name, c.remit_to from factoring_items fi join factoring_companies c on c.id = fi.company_id
        where fi.invoice_id = $1 and fi.status in ('submitted', 'funded') limit 1`,
      [id],
    );
    return { i, lines: await q<{ description: string; amount_cents: number }>("select description, amount_cents from invoice_lines where invoice_id = $1 order by id", [id]), factoring: factoring ?? null };
  }, "finance.view");
  if (!d) notFound();
  const { i } = d;
  return (
    <div className="statement">
      <style>{`
        .statement { background: #fff; color: #111; max-width: 800px; margin: 0 auto; padding: 40px; font-family: var(--font-body); min-height: 100vh; }
        .statement h1 { font-size: 22px; color: #111; } .statement table { width: 100%; border-collapse: collapse; margin-top: 8px; }
        .statement th, .statement td { border-bottom: 1px solid #ddd; padding: 7px 4px; background: none; color: #111; text-align: left; text-transform: none; letter-spacing: 0; font-size: 13px; }
        .statement .r { text-align: right; font-variant-numeric: tabular-nums; } .statement .muted { color: #555; }
        .statement .total td { font-weight: 700; font-size: 16px; border-top: 2px solid #111; }
        body { background: #fff !important; } @media print { .noprint { display: none; } .statement { padding: 0; } }
      `}</style>
      <div className="noprint" style={{ marginBottom: 20 }}><PrintButton /></div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div><h1>{i.e_name}</h1><div className="muted">{[i.e_address, i.e_phone].filter(Boolean).join(" · ")}</div><div className="muted">{[i.usdot && `USDOT ${i.usdot}`, mcNumber(i.mc)].filter(Boolean).join(" · ")}</div></div>
        <div style={{ textAlign: "right" }}><h1>INVOICE</h1><div><b>{i.invoice_number}</b></div><div className="muted">Issued {date(i.issue_date)}</div><div className="muted">Due {date(i.due_date)}</div></div>
      </div>
      <div style={{ marginTop: 24 }}><div className="muted">Bill to</div><b>{i.c_name}</b>{mcNumber(i.c_mc) && <span className="muted"> · {mcNumber(i.c_mc)}</span>}<div className="muted">{i.c_address}</div></div>
      {d.factoring && (
        <div style={{ marginTop: 18, padding: 12, border: "2px solid #111", background: "#f9fafb", fontSize: 13 }}>
          <b>NOTICE OF ASSIGNMENT:</b> This invoice has been assigned. Pay only to:{" "}
          <b>{d.factoring.name}</b>{d.factoring.remit_to ? ` — ${d.factoring.remit_to}` : ""}
        </div>
      )}
      <table style={{ marginTop: 24 }}>
        <thead><tr><th>Description</th><th className="r">Amount</th></tr></thead>
        <tbody>
          {d.lines.map((l, k) => <tr key={k}><td>{l.description}</td><td className="r">{moneyExact(l.amount_cents)}</td></tr>)}
          <tr className="total"><td>Total</td><td className="r">{moneyExact(Number(i.total_cents))}</td></tr>
          {Number(i.paid_cents) > 0 && <><tr><td>Paid</td><td className="r">({moneyExact(Number(i.paid_cents))})</td></tr><tr className="total"><td>Balance due</td><td className="r">{moneyExact(Number(i.balance_cents))}</td></tr></>}
        </tbody>
      </table>
      {i.notes && <p className="muted" style={{ marginTop: 20 }}>{i.notes}</p>}
      <p className="muted" style={{ marginTop: 30 }}>Thank you for your business.</p>
    </div>
  );
}
