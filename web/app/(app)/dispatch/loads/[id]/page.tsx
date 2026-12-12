import Link from "next/link";
import { Suggestions, type Suggestion } from "./Suggestions";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { moneyExact, money, num, dateTime, toLocalInput } from "@/lib/format";
import { NEXT, STATUSES, STATUS_LABEL, statusTone, type LoadStatus } from "@/lib/dispatch";
import { PageHeader } from "@/components/PageHeader";
import { DocsPanel } from "@/components/DocsPanel";
import { LoadForm } from "../../LoadForm";
import { loadFormOptions } from "../../options";
import { addLoadExpense, addLoadNote, dropLoadExpense, saveLoad, setLoadStatus, stopTime } from "../../actions";

type Load = {
  id: number; load_number: string | null; trip_id: string | null; source: string; batch_id: number | null; dispatch_status: LoadStatus;
  customer_id: number | null; customer: string | null; entity_id: number; entity: string; truck_id: number | null; unit_no: string | null;
  person_id: number | null; driver: string | null; revenue_cents: number; loaded_miles: number | null; equipment: string | null;
  weight_lbs: number | null; commodity: string | null; instructions: string | null; reference_numbers: string | null; status: string;
  dispatcher: string | null; delivered_at: Date | null;
};
type Stop = { late: boolean; id: number; seq: number; kind: string; facility: string | null; address: string | null; city: string; state: string; zip: string | null;
  appt_start: Date | null; appt_end: Date | null; arrived_at: Date | null; departed_at: Date | null; arrival_source: string | null; notes: string | null };

export default async function LoadPage(props: PageProps<"/dispatch/loads/[id]">) {
  const { id: raw } = await props.params;
  const id = Number(raw);
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [l] = await q<Load>(
      `select l.*, c.name customer, e.short_name entity, t.unit_no, p.full_name driver, us.name dispatcher
         from loads l join entities e on e.id = l.entity_id left join customers c on c.id = l.customer_id
         left join trucks t on t.id = l.truck_id left join people p on p.id = l.person_id left join users us on us.id = l.dispatcher_id
        where l.id = $1`, [id]);
    if (!l) return null;
    return {
      u, l,
      stops: await q<Stop>("select *, (arrived_at is null and coalesce(appt_end, appt_start) < now()) late from load_stops where load_id = $1 order by seq", [id]),
      events: await q<{ ts: Date; kind: string; from_status: string | null; to_status: string | null; body: string | null; source: string; name: string | null }>(
        "select e.ts, e.kind, e.from_status, e.to_status, e.body, e.source, us.name from load_events e left join users us on us.id = e.user_id where e.load_id = $1 order by e.ts desc limit 200", [id]),
      opts: sp.edit && has(u, "dispatch.edit") ? await loadFormOptions(q) : null,
      pay: await q<{ pay_cents: number; fuel_share_cents: number; expense_cents: number; revenue_status: string }>(
        "select pay_cents, fuel_share_cents, expense_cents, revenue_status from load_profit where load_id = $1", [id]),
      suggest: ["new", "available", "assigned", "on_hold"].includes(l.dispatch_status) && has(u, "dispatch.view")
        ? await q<Suggestion>("select * from app.suggest_trucks($1)", [id]) : [],
      expenses: await q<{ id: number; kind: string; amount_cents: number; paid_by: string; billable: boolean; reimburse: boolean; note: string | null }>(
        "select id, kind, amount_cents, paid_by, billable, reimburse, note from load_expenses where load_id = $1 order by id", [id]),
    };
  }, "dispatch.view", "finance.view");
  if (!d) notFound();
  const { l } = d;
  const canEdit = has(d.u, "dispatch.edit") && l.batch_id == null;
  const next = NEXT[l.dispatch_status];
  const late = (st: Stop) => st.late;
  const lp = d.pay[0];
  const profit = lp ? l.revenue_cents - lp.pay_cents - lp.expense_cents - lp.fuel_share_cents : null;

  if (d.opts && canEdit) {
    return (
      <>
        <PageHeader title={`Edit load ${l.load_number ?? l.trip_id}`} showFilters={false} />
        <p className="muted" style={{ marginTop: -8 }}><Link href="/dispatch">Dispatch</Link> / <Link href={`/dispatch/loads/${id}`}>Load {l.load_number}</Link></p>
        {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
        <LoadForm action={saveLoad.bind(null, id)} submit="Save changes" {...d.opts} initial={{
          load_number: l.load_number ?? l.trip_id ?? "", customer_id: l.customer_id, entity_id: l.entity_id, truck_id: l.truck_id, person_id: l.person_id,
          rate: (l.revenue_cents / 100).toFixed(2), equipment: l.equipment ?? "", weight_lbs: l.weight_lbs?.toString() ?? "", commodity: l.commodity ?? "",
          instructions: l.instructions ?? "", reference_numbers: l.reference_numbers ?? "", loaded_miles: l.loaded_miles?.toString() ?? "",
          stops: d.stops.map((x) => ({ kind: x.kind, facility: x.facility ?? "", address: x.address ?? "", city: x.city, state: x.state, zip: x.zip ?? "",
            appt_start: toLocalInput(x.appt_start), appt_end: toLocalInput(x.appt_end), notes: x.notes ?? "" })),
        }} />
      </>
    );
  }

  return (
    <>
      <PageHeader title={`Load ${l.load_number ?? l.trip_id}`} showFilters={false}>
        <span className={`badge ${statusTone(l.dispatch_status)}`} style={{ fontSize: 13, padding: "4px 12px" }}>{STATUS_LABEL[l.dispatch_status]}</span>
        {canEdit && <Link className="btn" href={`/dispatch/loads/${id}?edit=1`}>Edit</Link>}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}>
        <Link href="/dispatch">Dispatch</Link> / {l.customer ?? "No customer"} · {l.entity} · {l.source === "dispatch" ? `entered by ${l.dispatcher ?? "dispatch"}` : `imported (${l.source})`}
      </p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}

      <div className="grid g-wide">
        <div className="stack">
          <div className="panel">
            <div className="panel-head"><h2>Route</h2><span className="muted small">{num(l.loaded_miles)} loaded mi</span></div>
            {d.stops.length === 0 ? <p className="muted">No stops recorded{l.batch_id ? " (imported load)" : ""}.</p> : (
              <div className="stack" style={{ gap: 0 }}>
                {d.stops.map((st, i) => (
                  <div key={st.id} className="row" style={{ alignItems: "flex-start", gap: 14, padding: "12px 0", borderTop: i ? "1px solid var(--line)" : 0 }}>
                    <span className={`dot-status ${st.departed_at ? "green" : st.arrived_at ? "cyan" : late(st) ? "orange" : ""}`} style={{ marginTop: 6 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div><b style={{ textTransform: "capitalize" }}>{st.kind}</b> · {st.facility ?? ""} <span className="muted">{[st.address, `${st.city}, ${st.state}`, st.zip].filter(Boolean).join(" · ")}</span></div>
                      <div className="small muted">
                        Appointment {st.appt_start ? dateTime(st.appt_start) : "not set"}{st.appt_end ? ` – ${dateTime(st.appt_end)}` : ""}
                        {late(st) && <span className="neg"> · late, not arrived</span>}
                      </div>
                      <div className="small">
                        {st.arrived_at && <>Arrived {dateTime(st.arrived_at)} <span className="faint">({st.arrival_source})</span></>}
                        {st.departed_at && <> · Left {dateTime(st.departed_at)}</>}
                      </div>
                      {st.notes && <div className="small faint">{st.notes}</div>}
                    </div>
                    {canEdit && l.dispatch_status !== "cancelled" && (
                      <div className="row">
                        {!st.arrived_at && <form action={stopTime.bind(null, id, st.id, "arrived")}><button className="small">Arrived</button></form>}
                        {st.arrived_at && !st.departed_at && <form action={stopTime.bind(null, id, st.id, "departed")}><button className="small">Left</button></form>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {d.suggest.length > 0 && <Suggestions loadId={id} rows={d.suggest} canEdit={canEdit} currentTruck={l.truck_id} />}

          <div className="panel">
            <h2>Details</h2>
            <dl className="kv mt">
              <dt>Truck</dt><dd>{l.truck_id ? <Link href={`/trucks/${l.truck_id}`}>{l.unit_no}</Link> : <span className="neg">not assigned</span>}</dd>
              <dt>Driver</dt><dd>{l.person_id ? <Link href={`/people/${l.person_id}`}>{l.driver}</Link> : <span className="neg">not assigned</span>}</dd>
              <dt>Equipment</dt><dd>{l.equipment ?? "—"}</dd>
              <dt>Commodity / weight</dt><dd>{l.commodity ?? "—"}{l.weight_lbs ? ` · ${num(l.weight_lbs)} lbs` : ""}</dd>
              <dt>References</dt><dd>{l.reference_numbers ?? "—"}</dd>
              <dt>Instructions</dt><dd style={{ whiteSpace: "pre-wrap" }}>{l.instructions ?? "—"}</dd>
            </dl>
          </div>

          <DocsPanel link={{ load_id: id }} category="load" title="Load documents" hint="Rate confirmation, BOL, POD, receipts" />
        </div>

        <div className="stack">
          {canEdit && (
            <div className="panel">
              <h2>Status</h2>
              {next && (
                <form action={setLoadStatus.bind(null, id)} className="mt">
                  <input type="hidden" name="status" value={next} />
                  <button className="primary" style={{ width: "100%", justifyContent: "center" }}>Mark {STATUS_LABEL[next].toLowerCase()}</button>
                </form>
              )}
              <form action={setLoadStatus.bind(null, id)} className="stack mt">
                <div className="row">
                  <select name="status" defaultValue={l.dispatch_status} aria-label="Set status" style={{ flex: 1 }}>
                    {STATUSES.map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}
                  </select>
                  <button>Set</button>
                </div>
                <input name="note" placeholder="Note (optional) — e.g. reason for hold" />
                <label className="check small muted"><input type="checkbox" name="paid_cancel" /> If cancelling: still paid (TONU / cancellation fee)</label>
              </form>
            </div>
          )}
          <div className="panel">
            <h2>Money</h2>
            <table className="mt"><tbody>
              <tr><td className="muted">Rate</td><td className="num"><b>{moneyExact(l.revenue_cents)}</b></td></tr>
              {l.loaded_miles ? <tr><td className="muted">Rate per loaded mile</td><td className="num">{money(l.revenue_cents / Number(l.loaded_miles))}</td></tr> : null}
              {lp && <>
                <tr><td className="muted">Driver/owner pay (by pay terms)</td><td className="num">−{moneyExact(lp.pay_cents)}</td></tr>
                <tr><td className="muted">Load expenses</td><td className="num">−{moneyExact(lp.expense_cents)}</td></tr>
                <tr><td className="muted">Fuel share (truck&apos;s month, by miles)</td><td className="num">−{moneyExact(lp.fuel_share_cents)}</td></tr>
                <tr><td><b>Load profit</b></td><td className={`num ${profit != null && profit < 0 ? "neg" : "pos"}`}><b>{moneyExact(profit)}</b></td></tr>
              </>}
              <tr><td className="muted">Revenue</td><td className="num"><span className={`badge ${lp?.revenue_status === "final" ? "ok" : lp?.revenue_status === "pending" ? "med" : "info"}`}>{lp?.revenue_status ?? "—"}</span></td></tr>
            </tbody></table>
            <p className="small faint mt">Estimated until delivered · pending until the customer pays · final when paid.</p>
          </div>
          <div className="panel">
            <h2>Load expenses</h2>
            {d.expenses.length === 0 ? <p className="muted small mt">None recorded.</p> : (
              <table className="mt"><tbody>{d.expenses.map((e) => (
                <tr key={e.id}>
                  <td style={{ textTransform: "capitalize" }}>{e.kind}{e.note ? <span className="faint small"> · {e.note}</span> : null}
                    <div className="small muted">{e.paid_by === "driver" ? "driver paid" : "company paid"}{e.billable ? " · bill customer" : ""}{e.reimburse ? " · reimburse driver" : ""}</div></td>
                  <td className="num">{moneyExact(e.amount_cents)}</td>
                  <td>{canEdit && <form action={dropLoadExpense.bind(null, id, e.id)}><button className="small danger" aria-label="Remove expense">✕</button></form>}</td>
                </tr>))}</tbody></table>
            )}
            {canEdit && (
              <form action={addLoadExpense.bind(null, id)} className="stack mt">
                <div className="row">
                  <select name="kind" aria-label="Expense type">{["lumper", "tolls", "scale", "detention", "layover", "parking", "repair", "permit", "other"].map((k) => <option key={k} value={k}>{k}</option>)}</select>
                  <input name="amount" inputMode="decimal" placeholder="0.00" aria-label="Amount" style={{ width: 90 }} />
                  <select name="paid_by" aria-label="Paid by"><option value="company">company paid</option><option value="driver">driver paid</option></select>
                </div>
                <div className="row small">
                  <label className="check"><input type="checkbox" name="billable" /> bill customer</label>
                  <label className="check"><input type="checkbox" name="reimburse" /> reimburse driver</label>
                  <input name="note" placeholder="note" aria-label="Note" style={{ flex: 1 }} />
                  <button className="small">Add</button>
                </div>
              </form>
            )}
          </div>
          <div className="panel">
            <h2>History</h2>
            <form action={addLoadNote.bind(null, id)} className="row mt">
              <input name="body" placeholder="Add a note (call with broker, delay…)" style={{ flex: 1 }} />
              <button className="small">Add</button>
            </form>
            <div className="stack mt" style={{ gap: 10 }}>
              {d.events.map((e, i) => (
                <div key={i} className="small">
                  <div className="muted">{dateTime(e.ts)} · {e.name ?? e.source}</div>
                  <div>
                    {e.kind === "status" ? <>Status → <b>{STATUS_LABEL[e.to_status as LoadStatus] ?? e.to_status}</b>{e.body ? ` — ${e.body}` : ""}</> : e.body}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
