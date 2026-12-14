import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { moneyExact, date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { addLine, applyRepayment, removeLine, setLine, setStatus } from "../actions";

export default async function SettlementReview(props: PageProps<"/settlements/[id]">) {
  const { id: raw } = await props.params;
  if (!/^\d{1,15}$/.test(raw)) notFound();
  const id = Number(raw);
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [s] = await q<{ id: number; person_id: number; full_name: string; role: string; unit_no: string; truck_id: number; short_name: string; period_start: string; period_end: string;
      gross_cents: number; tier_percent: number; pay_cents: number; additions_cents: number; deductions_cents: number; net_cents: number; status: string; review_notes: string | null;
      team_split: boolean; void_reason: string | null; paid_at: string | null; paid_method: string | null; approver: string | null; approved_at: Date | null }>(
      `select s.id, s.person_id, s.truck_id, s.entity_id, s.period_start, s.period_end, s.gross_cents, s.tier_percent::float8 tier_percent,
              s.pay_cents, s.additions_cents, s.deductions_cents, s.net_cents, s.status, s.review_notes, s.team_split, s.void_reason,
              s.paid_at, s.paid_method, s.approved_at, p.full_name, p.role, t.unit_no, e.short_name, us.name approver
         from settlements s join people p on p.id = s.person_id
         join trucks t on t.id = s.truck_id join entities e on e.id = s.entity_id left join users us on us.id = s.approved_by where s.id = $1`, [id]);
    if (!s) return null;
    return {
      u, s,
      lines: await q<{ id: number; type: string; label: string; amount_cents: number; tier_percent: number | null; pay_cents: number | null; confirm_state: string | null; note: string | null; recurring_cost_id: number | null; origin: string | null;
        trip_id: string | null; pu_date: string | null; rate_verified: boolean | null; load_count_in_trip: number | null; status: string | null; pod_hold_pay: boolean | null; pod_verified: boolean | null }>(
        `select sl.id, sl.type, sl.label, sl.amount_cents, sl.tier_percent::float8 tier_percent, sl.pay_cents, sl.confirm_state, sl.note, sl.recurring_cost_id, sl.origin,
                l.trip_id, l.pu_date, l.rate_verified, l.load_count_in_trip, l.status, l.pod_hold_pay, l.pod_verified from settlement_lines sl left join loads l on l.id = sl.load_id
          where sl.settlement_id = $1 order by sl.type <> 'load', l.pu_date, sl.id`, [id]),
      balance: (await q<{ b: number }>("select coalesce(sum(amount_cents),0)::bigint b from person_ledger where person_id = $1", [s.person_id]))[0].b,
    };
  }, "settlements.view");
  if (!d) notFound();
  const { s } = d;
  const editable = has(d.u, "settlements.edit") && ["draft", "reviewed"].includes(s.status);
  const loads = d.lines.filter((l) => l.type === "load");
  const deds = d.lines.filter((l) => l.type === "deduction");
  const adds = d.lines.filter((l) => l.type === "addition");
  const pending = deds.filter((l) => l.confirm_state === "pending").length;
  const tiers = [...new Set(loads.map((l) => Number(l.tier_percent)))];
  return (
    <>
      <PageHeader title={`Settlement · ${s.full_name}`} showFilters={false}>
        <Link className="btn" href={`/statement/${id}`} target="_blank">Statement (print / PDF)</Link>
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}>
        <Link href="/settlements">Settlements</Link> / {s.short_name} · truck <Link href={`/trucks/${s.truck_id}`}>{s.unit_no}</Link> · {date(s.period_start)} – {date(s.period_end)} ·{" "}
        <span className={`badge ${s.status === "paid" ? "ok" : s.status === "draft" ? "warn" : ""}`}>{s.status}</span>
        {s.approver && <> · approved by {s.approver}</>}{s.paid_at && <> · paid {date(s.paid_at)} by {s.paid_method}</>}{s.void_reason && <> · void: {s.void_reason}</>}
      </p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {s.review_notes && <div className="notice" style={{ marginBottom: 12, whiteSpace: "pre-line" }}><b style={{ color: "var(--text)" }}>Check before approving:</b>{"\n"}{s.review_notes}</div>}

      <div className="grid g-wide">
        <div className="stack">
          <div className="panel">
            <h2>Loads</h2>
            <div className="table-wrap mt"><table>
              <thead><tr><th>Pickup</th><th>Trip</th><th>Route</th><th className="num">Rate</th><th className="num">Pay terms</th><th className="num">Pay</th><th>Flags</th></tr></thead>
              <tbody>{loads.map((l) => (
                <tr key={l.id}><td className="small">{date(l.pu_date)}</td><td className="mono">{l.trip_id}</td><td>{l.label}</td><td className="num">{moneyExact(l.amount_cents)}</td><td className="num small">{l.tier_percent != null ? `${Number(l.tier_percent)}%` : l.note}</td><td className="num">{l.pay_cents != null ? moneyExact(l.pay_cents) : "—"}</td>
                  <td>{(l.load_count_in_trip ?? 1) > 1 && !l.rate_verified && <span className="badge high">rate unverified</span>}{l.status === "tonu" && <span className="badge med">TONU</span>}{l.pod_hold_pay && !l.pod_verified && <span className="badge high">POD hold</span>}</td></tr>))}
                {loads.length === 0 && <tr><td colSpan={7} className="muted">No loads this period.</td></tr>}
              </tbody>
            </table></div>
            <p className="mt" style={{ fontSize: 15 }}>
              {loads.every((l) => l.tier_percent != null) && tiers.length === 1
                ? <>Gross {moneyExact(s.gross_cents)} × {tiers[0]}% = <b>{moneyExact(s.pay_cents)}</b></>
                : <>Pay = sum of each load&apos;s pay above = <b>{moneyExact(s.pay_cents)}</b></>}
            </p>
          </div>

          <div className="panel">
            <h2>Deductions {pending > 0 && <span className="badge high">{pending} to confirm</span>}</h2>
            {deds.length === 0 ? <p className="muted">None{s.role === "driver" ? " — company drivers usually have no deductions" : ""}.</p> : (
              <table className="mt"><tbody>{deds.map((l) => (
                <tr key={l.id} style={l.confirm_state === "waived" ? { opacity: 0.5 } : undefined}>
                  <td>{l.label}{l.origin === "carryover" && <> <span className="badge warn">carryover</span></>}{l.note && <div className="small muted">{l.note}</div>}</td>
                  <td className="num">{l.confirm_state === "waived" ? <s>{moneyExact(l.amount_cents)}</s> : moneyExact(l.amount_cents)}</td>
                  <td>{l.confirm_state === "pending" ? <span className="badge warn">confirm?</span> : <span className={`badge ${l.confirm_state === "waived" ? "" : "ok"}`}>{l.confirm_state ?? "confirmed"}</span>}</td>
                  <td>{editable && (
                    <div className="row">
                      {l.confirm_state !== "confirmed" && <form action={setLine.bind(null, id, l.id, "confirmed")}><button className="small">Confirm</button></form>}
                      {l.confirm_state !== "waived" && <form action={setLine.bind(null, id, l.id, "waived")} className="row"><input name="reason" placeholder="waive reason" style={{ width: 120 }} /><button className="small">Waive</button></form>}
                      {!l.recurring_cost_id && l.label !== "Fuel" && <form action={removeLine.bind(null, id, l.id)}><button className="small danger">✕</button></form>}
                    </div>
                  )}</td>
                </tr>))}</tbody></table>
            )}
            {adds.length > 0 && <><h2 className="mt">Additions</h2><table className="mt"><tbody>{adds.map((l) => (
              <tr key={l.id}><td>{l.label}{l.note && <div className="small muted">{l.note}</div>}</td><td className="num pos">+{moneyExact(l.amount_cents)}</td>
                <td>{editable && <form action={removeLine.bind(null, id, l.id)}><button className="small danger">✕</button></form>}</td></tr>))}</tbody></table></>}
            {editable && (
              <form action={addLine.bind(null, id)} className="row mt" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
                <select name="type"><option value="deduction">Deduction</option><option value="addition">Addition (bonus)</option></select>
                <input name="label" placeholder="e.g. Oil change, permit, bonus" required />
                <input name="amount" placeholder="0.00" inputMode="decimal" style={{ width: 100 }} required />
                <button className="small">Add</button>
              </form>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="panel">
            <h2>Totals</h2>
            <table className="mt"><tbody>
              <tr><td className="muted">Gross</td><td className="num">{moneyExact(s.gross_cents)}</td></tr>
              <tr><td className="muted">Pay</td><td className="num">{moneyExact(s.pay_cents)}</td></tr>
              <tr><td className="muted">Additions</td><td className="num">+{moneyExact(s.additions_cents)}</td></tr>
              <tr><td className="muted">Deductions</td><td className="num">−{moneyExact(s.deductions_cents)}</td></tr>
              {s.team_split && <tr><td className="muted">Owner team: your 50%</td><td className="num">÷ 2</td></tr>}
              <tr><td><b>Net pay</b></td><td className="num" style={{ fontSize: 18 }}><b>{moneyExact(s.net_cents)}</b></td></tr>
            </tbody></table>
          </div>

          <div className="panel">
            <h2>Ledger</h2>
            <p className="muted small">{d.balance > 0 ? <>Owes the company <b className="neg">{moneyExact(d.balance)}</b> (deposits/advances).</> : d.balance < 0 ? <>Company owes {moneyExact(-d.balance)}.</> : "No open balance."} <Link href={`/people/${s.person_id}?tab=ledger`}>Ledger →</Link></p>
            {editable && d.balance > 0 && (
              <form action={applyRepayment.bind(null, id)} className="row"><input name="amount" placeholder="repay 0.00" inputMode="decimal" style={{ width: 120 }} /><button className="small">Apply repayment</button></form>
            )}
          </div>

          <div className="panel">
            <h2>Status</h2>
            <div className="stack mt">
              {s.status === "draft" && has(d.u, "settlements.edit") && (
                <form action={setStatus.bind(null, id, "reviewed")}><button className="primary" disabled={pending > 0}>Mark reviewed</button>{pending > 0 && <span className="small muted"> — confirm or waive deductions first</span>}</form>
              )}
              {s.status === "reviewed" && has(d.u, "settlements.approve") && (
                <form action={setStatus.bind(null, id, "approved")}><button className="primary">Approve</button></form>
              )}
              {s.status === "approved" && has(d.u, "settlements.edit") && (
                <form action={setStatus.bind(null, id, "paid")} className="stack">
                  <div className="row"><input type="date" name="paid_at" required /><input name="paid_method" placeholder="Zelle, check #, ACH" required /></div>
                  <button>Mark paid</button><span className="small faint">Payment happens outside ABN.</span>
                </form>
              )}
              {s.status !== "void" && has(d.u, "settlements.edit") && (
                <form action={setStatus.bind(null, id, "void")} className="row"><input name="void_reason" placeholder="reason" /><button className="danger small">Void</button></form>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
