import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { money, date, dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { addNote, closeAlert } from "../actions";
import { AfterAlert } from "../AfterAlert";

function Evidence({ ev }: { ev: Record<string, unknown> }) {
  const rows = (ev.rows as Record<string, unknown>[] | undefined) ?? [];
  const facts = Object.entries(ev).filter(([k]) => k !== "rows" && !k.endsWith("_ids"));
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const fmt = (k: string, v: unknown) => v == null ? "—" : k.endsWith("_cents") ? money(Number(v)) : typeof v === "object" ? JSON.stringify(v) : String(v);
  return (
    <>
      {facts.length > 0 && <dl className="kv">{facts.map(([k, v]) => <Fragment key={k}><dt>{k.replace(/_cents$/, "").replaceAll("_", " ")}</dt><dd>{fmt(k, v)}</dd></Fragment>)}</dl>}
      {rows.length > 0 && (
        <div className="table-wrap mt"><table>
          <thead><tr>{cols.map((c) => <th key={c}>{c.replace(/_cents$/, "").replaceAll("_", " ")}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} className={c.endsWith("_cents") ? "num" : ""}>{fmt(c, r[c])}</td>)}</tr>)}</tbody>
        </table></div>
      )}
    </>
  );
}

export default async function AlertPage(props: PageProps<"/alerts/[id]">) {
  const { id } = await props.params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [a] = await q<{ id: number; rule_code: string; severity: string; title: string; status: string; note: string | null; amount_cents: number | null; evidence: Record<string, unknown>;
      period_start: string | null; period_end: string | null; unit_no: string | null; truck_id: number | null; full_name: string | null; person_id: number | null; rule_name: string; rule_desc: string; closed_at: Date | null; closer: string | null }>(
      `select a.*, t.unit_no, p.full_name, r.name rule_name, r.description rule_desc, us.name closer
         from alerts a join alert_rule_settings r on r.rule_code = a.rule_code left join trucks t on t.id = a.truck_id
         left join people p on p.id = a.person_id left join users us on us.id = a.closed_by where a.id = $1`, [id]);
    if (!a) return null;
    return { u, a, notes: await q<{ body: string; created_at: Date; name: string | null }>(
      "select n.body, n.created_at, us.name from alert_notes n left join users us on us.id = n.user_id where n.alert_id = $1 order by n.created_at", [id]) };
  }, "alerts.view");
  if (!d) notFound();
  const { a } = d;
  return (
    <>
      <PageHeader title={a.title} showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}>
        <Link href="/alerts">Alerts</Link> / <span className={`badge ${a.severity}`}>{a.rule_code}</span> {a.rule_name} — {a.rule_desc}
      </p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>Saved.</div>}
      <div className="grid g-wide">
        <div className="stack">
          <div className="panel">
            <dl className="kv">
              <dt>Status</dt><dd><span className={`badge ${a.status === "open" ? "warn" : "ok"}`}>{a.status}</span>{a.closed_at && <span className="muted small"> by {a.closer} {dateTime(a.closed_at)}</span>}</dd>
              <dt>Truck</dt><dd>{a.truck_id ? <Link href={`/trucks/${a.truck_id}`}>{a.unit_no}</Link> : "—"}</dd>
              <dt>Person</dt><dd>{a.person_id ? <Link href={`/people/${a.person_id}`}>{a.full_name}</Link> : "—"}</dd>
              <dt>Period</dt><dd>{date(a.period_start)}{a.period_end && a.period_end !== a.period_start ? ` – ${date(a.period_end)}` : ""}</dd>
              <dt>$ at stake</dt><dd>{a.amount_cents ? money(Math.abs(a.amount_cents)) : "—"}</dd>
              {a.note && <><dt>Closing note</dt><dd>{a.note}</dd></>}
            </dl>
          </div>
          <div className="panel"><h2>Evidence</h2><div className="mt"><Evidence ev={a.evidence} /></div></div>
        </div>
        <div className="stack">
          {has(d.u, "alerts.approve") && (
            <div className="panel">
              <h2>{a.status === "open" ? "Close this alert" : "Change status"}</h2>
              <form action={closeAlert.bind(null, a.id)} className="stack mt">
                <div className="field"><label>Outcome</label><select name="status" defaultValue={a.status === "open" ? "explained" : "open"}>
                  <option value="explained">Explained — there is a good reason</option>
                  <option value="confirmed">Confirmed — money lost or owed</option>
                  {a.status !== "open" && <option value="open">Reopen</option>}
                </select></div>
                <div className="field"><label>Note (required)</label><textarea name="note" placeholder="e.g. reefer fuel on the same card; checked with dispatch" /></div>
                {a.person_id && <div className="field"><label>If confirmed: amount the person owes ($, optional)</label><input name="ledger_amount" inputMode="decimal" placeholder="adds a ledger entry" /></div>}
                <button className="primary">Save</button>
              </form>
            </div>
          )}
          <AfterAlert a={a} />
          <div className="panel">
            <h2>Notes</h2>
            <div className="stack mt" style={{ gap: 10 }}>
              {d.notes.length === 0 && <p className="muted">No notes yet.</p>}
              {d.notes.map((n, i) => <div key={i}><div className="small muted">{n.name ?? "system"} · {dateTime(n.created_at)}</div><div>{n.body}</div></div>)}
            </div>
            <form action={addNote.bind(null, a.id)} className="stack mt">
              <textarea name="body" placeholder="Add a note (what you checked, who you asked)" />
              <button>Add note</button>
            </form>
          </div>
        </div>
      </div>
    </>
  );
}
