import { notFound } from "next/navigation";
import { db } from "@/lib/auth";
import { moneyExact, date, mcNumber } from "@/lib/format";
import { PrintButton } from "./PrintButton";

export const metadata = { title: "Settlement Statement" };

export default async function Statement(props: PageProps<"/statement/[id]">) {
  const { id } = await props.params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const d = await db(async (q) => {
    const [s] = await q<{ full_name: string; unit_no: string; period_start: string; period_end: string; gross_cents: number; tier_percent: number; pay_cents: number;
      additions_cents: number; deductions_cents: number; net_cents: number; status: string; team_split: boolean; name: string; usdot: string | null; mc: string | null; address: string | null; phone: string | null }>(
      `select s.gross_cents, s.tier_percent::float8 tier_percent, s.pay_cents, s.additions_cents, s.deductions_cents, s.net_cents,
              s.status, s.team_split, s.period_start, s.period_end,
              p.full_name, t.unit_no, e.name, e.usdot, e.mc, e.address, e.phone from settlements s join people p on p.id = s.person_id
         join trucks t on t.id = s.truck_id join entities e on e.id = s.entity_id where s.id = $1`, [id]);
    if (!s) return null;
    const lines = await q<{ type: string; label: string; amount_cents: number; confirm_state: string | null; pu_date: string | null; pay_cents: number | null; tier_percent: number | null; note: string | null }>(
      `select sl.type, sl.label, sl.amount_cents, sl.confirm_state, l.pu_date, sl.pay_cents, sl.tier_percent::float8 tier_percent, sl.note from settlement_lines sl left join loads l on l.id = sl.load_id
        where sl.settlement_id = $1 and coalesce(sl.confirm_state,'confirmed') <> 'waived' order by sl.type <> 'load', l.pu_date, sl.id`, [id]);
    return { s, lines };
  }, "settlements.view", "portal.view");
  if (!d) notFound();
  const { s } = d;
  return (
    <div className="statement">
      <style>{`
        .statement { background: #fff; color: #111; max-width: 800px; margin: 0 auto; padding: 40px; font-family: var(--font-body); min-height: 100vh; }
        .statement h1 { font-size: 22px; } .statement table { width: 100%; border-collapse: collapse; margin-top: 8px; }
        .statement th, .statement td { border-bottom: 1px solid #ddd; padding: 6px 4px; background: none; color: #111; text-align: left; }
        .statement .r { text-align: right; font-variant-numeric: tabular-nums; } .statement .muted { color: #555; }
        .statement .total td { font-weight: 700; font-size: 16px; border-top: 2px solid #111; }
        .statement .draft { color: #b45309; border: 2px solid #b45309; padding: 2px 8px; display: inline-block; font-weight: 700; }
        body { background: #fff !important; } @media print { .noprint { display: none; } .statement { padding: 0; } }
      `}</style>
      <div className="noprint" style={{ marginBottom: 20 }}><PrintButton /></div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div><h1>{s.name}</h1><div className="muted">{[s.address, s.phone].filter(Boolean).join(" · ")}</div><div className="muted">{[s.usdot && `USDOT ${s.usdot}`, mcNumber(s.mc)].filter(Boolean).join(" · ")}</div></div>
        <div style={{ textAlign: "right" }}><h1>Settlement Statement</h1>{s.status !== "approved" && s.status !== "paid" && <div className="draft">{s.status.toUpperCase()} — NOT FINAL</div>}</div>
      </div>
      <table style={{ marginTop: 24 }}><tbody>
        <tr><td className="muted">Pay to</td><td><b>{s.full_name}</b></td><td className="muted">Truck</td><td>{s.unit_no}</td></tr>
        <tr><td className="muted">Period</td><td>{date(s.period_start)} – {date(s.period_end)}</td><td className="muted">Pay</td><td>{Number(s.tier_percent) ? `${Number(s.tier_percent)}% of gross` : "per load / per mile"}{s.team_split ? " (team, split 50/50)" : ""}</td></tr>
      </tbody></table>
      <h3 style={{ marginTop: 24, color: "#111" }}>Loads</h3>
      <table><thead><tr><th>Date</th><th>Route</th><th className="r">Total Gross</th><th className="r">Pay</th></tr></thead>
        <tbody>{d.lines.filter((l) => l.type === "load").map((l, i) => <tr key={i}><td>{date(l.pu_date)}</td><td>{l.label}{l.tier_percent == null && l.note ? <span className="muted"> ({l.note})</span> : null}</td><td className="r">{moneyExact(l.amount_cents)}</td><td className="r">{l.pay_cents != null ? moneyExact(l.pay_cents) : ""}</td></tr>)}</tbody></table>
      <table style={{ marginTop: 16 }}><tbody>
        <tr><td>Total Gross</td><td className="r">{moneyExact(s.gross_cents)}</td></tr>
        <tr><td>Pay{d.lines.every((l) => l.type !== "load" || l.tier_percent != null) ? ` (${Number(s.tier_percent)}%)` : ""}</td><td className="r">{moneyExact(s.pay_cents)}</td></tr>
        {d.lines.filter((l) => l.type === "addition").map((l, i) => <tr key={"a" + i}><td>+ {l.label}</td><td className="r">{moneyExact(l.amount_cents)}</td></tr>)}
        {d.lines.filter((l) => l.type === "deduction").map((l, i) => <tr key={"d" + i}><td>− {l.label}</td><td className="r">({moneyExact(l.amount_cents)})</td></tr>)}
        {s.team_split && <tr><td>Your share (50%)</td><td className="r">÷ 2</td></tr>}
        <tr className="total"><td>Net Pay</td><td className="r">{moneyExact(s.net_cents)}</td></tr>
      </tbody></table>
    </div>
  );
}
