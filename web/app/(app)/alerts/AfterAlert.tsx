import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, moneyExact } from "@/lib/format";
import { addException, addRecovery, removeRecovery } from "./actions";

const KINDS: [string, string][] = [["refund", "Paid back to the company"], ["deducted", "Taken from the person's pay"], ["cancelled", "Payment stopped in time"], ["other", "Other"]];
type AlertRef = { id: number; rule_code: string; rule_name: string; truck_id: number | null; unit_no: string | null; person_id: number | null; full_name: string | null; amount_cents: number | null; period_start: string | null; status: string };

/** Money that came back because of this alert, and "this is fine, don't tell me again". */
export async function AfterAlert({ a }: { a: AlertRef }) {
  const d = await db(async (q, u) => {
    const can = has(u, "alerts.approve"), since = a.period_start;
    return {
      can, today: (await q<{ d: string }>("select current_date::text d"))[0].d,
      recoveries: await q<{ id: number; kind: string; amount_cents: number; recovered_on: string; note: string; bank_tx_id: number | null; ledger_id: number | null; name: string | null }>(
        `select r.id, r.kind, r.amount_cents, r.recovered_on::text, r.note, r.bank_tx_id, r.ledger_id, us.name
           from recoveries r left join users us on us.id = r.created_by where r.alert_id = $1 order by r.recovered_on, r.id`, [a.id]),
      exceptions: await q<{ id: number; reason: string; until: string | null; who: string }>(
        `select x.id, x.reason, x.until::text, concat_ws(', ', 'truck ' || t.unit_no, p.full_name, '“' || x.text_contains || '”') who
           from alert_exceptions x left join trucks t on t.id = x.truck_id left join people p on p.id = x.person_id
          where x.rule_code = $1 and x.active and (x.until is null or x.until >= current_date)
            and (x.truck_id is null or x.truck_id = $2) and (x.person_id is null or x.person_id = $3) order by x.id`, [a.rule_code, a.truck_id, a.person_id]),
      // deposits since the alert's period, the closest amounts first
      deposits: can && has(u, "finance.view") ? await q<{ id: number; d: string; amount_cents: number; description: string }>(
        `select b.id, b.posted_date::text d, b.amount_cents, left(b.description, 50) description from bank_tx b
          where b.amount_cents > 0 and b.posted_date >= coalesce($1::date, current_date - 180) and not exists (select 1 from recoveries r where r.bank_tx_id = b.id)
          order by abs(b.amount_cents - abs(coalesce($2::bigint, 0))), b.posted_date desc limit 40`, [since, a.amount_cents]) : [],
      ledger: can && a.person_id && has(u, "settlements.view") ? await q<{ id: number; ts: string; amount_cents: number; note: string | null }>(
        `select l.id, l.ts::text, l.amount_cents, left(coalesce(l.note, l.type), 50) note from person_ledger l
          where l.person_id = $1 and l.amount_cents > 0 and not exists (select 1 from recoveries r where r.ledger_id = l.id) order by (l.alert_id = $2) desc nulls last, l.ts desc limit 20`, [a.person_id, a.id]) : [],
    };
  }, "alerts.view");
  const total = d.recoveries.reduce((s, r) => s + r.amount_cents, 0);
  return (
    <>
      <div className="panel">
        <div className="panel-head"><h2>Money recovered</h2>{total > 0 && <b className="pos">{moneyExact(total)}</b>}</div>
        {d.recoveries.length === 0 ? <p className="muted small">Nothing recorded yet.</p> : (
          <table><tbody>{d.recoveries.map((r) => (
            <tr key={r.id}>
              <td>{KINDS.find(([k]) => k === r.kind)?.[1] ?? r.kind} <span className={`badge ${r.bank_tx_id || r.ledger_id ? "ok" : "warn"}`}>{r.bank_tx_id ? "deposit" : r.ledger_id ? "ledger entry" : "no proof yet"}</span>
                <div className="small muted">{date(r.recovered_on)} · {r.name ?? "system"} · {r.note}</div></td>
              <td className="num">{moneyExact(r.amount_cents)}</td>
              <td>{d.can && <form action={removeRecovery.bind(null, a.id, r.id)}><button className="small danger" aria-label={`Remove ${moneyExact(r.amount_cents)} recovered`}>✕</button></form>}</td>
            </tr>))}</tbody></table>
        )}
        {d.can && (
          <details className="mt">
            <summary className="small" style={{ cursor: "pointer", color: "var(--accent)" }}>Record money that came back</summary>
            <form action={addRecovery.bind(null, a.id)} className="stack mt">
              <div className="field"><label htmlFor="rec-kind">How</label><select id="rec-kind" name="kind">{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="rec-amount">Amount ($)</label><input id="rec-amount" name="amount" inputMode="decimal" placeholder="250.00" required /></div>
              <div className="field"><label htmlFor="rec-date">Date</label><input id="rec-date" type="date" name="recovered_on" defaultValue={d.today} max={d.today} required /></div>
              <div className="field"><label htmlFor="rec-proof">Proof</label>
                <select id="rec-proof" name="proof" defaultValue="">
                  <option value="">None yet: shown as not proven</option>
                  {d.deposits.length > 0 && <optgroup label="Bank deposits">{d.deposits.map((b) => <option key={b.id} value={`bank:${b.id}`}>{date(b.d)} · {moneyExact(b.amount_cents)} · {b.description}</option>)}</optgroup>}
                  {d.ledger.length > 0 && <optgroup label={`Ledger of ${a.full_name}`}>{d.ledger.map((l) => <option key={l.id} value={`ledger:${l.id}`}>{date(l.ts)} · {moneyExact(l.amount_cents)} · {l.note}</option>)}</optgroup>}
                </select></div>
              <div className="field"><label htmlFor="rec-note">Note</label><input id="rec-note" name="note" placeholder="e.g. card company refunded the double charge" required /></div>
              <button className="primary">Save</button>
            </form>
          </details>
        )}
      </div>
      <div className="panel">
        <h2>Don&apos;t alert about this again</h2>
        {d.exceptions.map((x) => (
          <p key={x.id} className="small mt">Already quiet for {x.who}{x.until ? ` until ${date(x.until)}` : ""}: {x.reason} <Link href={`/admin/alert-exceptions/${x.id}`}>change</Link></p>
        ))}
        {d.can ? (
          <details className="mt">
            <summary className="small" style={{ cursor: "pointer", color: "var(--accent)" }}>This is fine: add an exception</summary>
            <form action={addException.bind(null, a.id)} className="stack mt">
              <p className="small muted">Rule {a.rule_code} ({a.rule_name}) stays quiet only when everything you pick here matches.</p>
              {a.truck_id && <label className="check"><input type="checkbox" name="truck" defaultChecked /> Truck {a.unit_no}</label>}
              {a.person_id && <label className="check"><input type="checkbox" name="person" defaultChecked={!a.truck_id} /> {a.full_name}</label>}
              <div className="field"><label htmlFor="ex-text">The alert contains this text{a.truck_id || a.person_id ? " (optional)" : ""}</label><input id="ex-text" name="text_contains" minLength={4} placeholder="e.g. the payee's name" required={!a.truck_id && !a.person_id} /></div>
              <div className="field"><label htmlFor="ex-max">Still alert above ($, optional)</label><input id="ex-max" name="max" inputMode="decimal" placeholder="500.00" /></div>
              <div className="field"><label htmlFor="ex-until">Until (empty = no end)</label><input id="ex-until" type="date" name="until" min={d.today} /></div>
              <div className="field"><label htmlFor="ex-reason">Reason</label><input id="ex-reason" name="reason" minLength={5} placeholder="e.g. extra fuel tank fitted in October" required /></div>
              {a.status === "open" && <label className="check"><input type="checkbox" name="close" defaultChecked /> Close this alert as explained</label>}
              <button>Add exception</button>
            </form>
          </details>
        ) : d.exceptions.length === 0 && <p className="muted small mt">No exceptions for this rule here.</p>}
      </div>
    </>
  );
}
