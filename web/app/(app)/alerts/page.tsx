import Link from "next/link";
import { db, can } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { runRules } from "./actions";

export const metadata = { title: "Alerts" };

export default async function Alerts(props: PageProps<"/alerts">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const status = typeof sp.status === "string" ? sp.status : "open";
  const rule = typeof sp.rule === "string" ? sp.rule : "";
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    rows: await q<{ id: number; rule_code: string; severity: string; title: string; unit_no: string | null; truck_id: number | null; full_name: string | null; amount_cents: number | null; status: string; period_start: string | null; created_at: Date; notes: number }>(
      `select a.id, a.rule_code, a.severity, a.title, t.unit_no, t.id truck_id, p.full_name, a.amount_cents, a.status, a.period_start, a.created_at,
              (select count(*)::int from alert_notes n where n.alert_id = a.id) notes
         from alerts a left join trucks t on t.id = a.truck_id left join people p on p.id = a.person_id
        where ($1 = 'all' or a.status = $1) and ($2 = '' or a.rule_code = $2) and ${entityCond("a.entity_id", 3)}
        order by a.status = 'open' desc, case a.severity when 'high' then 0 when 'med' then 1 else 2 end, a.created_at desc limit 500`,
      [status, rule, f.entityId]),
    rules: await q<{ rule_code: string; name: string; enabled: boolean; open: number }>(
      `select r.rule_code, r.name, r.enabled, (select count(*)::int from alerts a where a.rule_code = r.rule_code and a.status = 'open') open
         from alert_rule_settings r order by r.rule_code`),
  }), "admin", "owner", "bookkeeper");
  return (
    <>
      <PageHeader title="Alerts" entities={d.entities} showMonth={false}>
        {can.importData(d.u.role) && (
          <form action={runRules} className="row">
            <input type="month" name="month" defaultValue={f.m} aria-label="Month to check" />
            <button className="primary">Run rules</button>
          </form>
        )}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}>Alerts are flags, not accusations. Review the evidence and add a note before closing.</p>
      {sp.ran && <div className="success" style={{ marginBottom: 12 }}>{String(sp.ran)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">{["open", "explained", "confirmed", "all"].map((s) => <Link key={s} href={href("/alerts", sp, { status: s })} className={status === s ? "on" : ""}>{s}</Link>)}</div>
        <div className="seg" style={{ flexWrap: "wrap" }}>
          <Link href={href("/alerts", sp, { rule: null, status })} className={!rule ? "on" : ""}>All rules</Link>
          {d.rules.filter((r) => r.open || r.rule_code === rule).map((r) => <Link key={r.rule_code} href={href("/alerts", sp, { rule: r.rule_code, status })} className={rule === r.rule_code ? "on" : ""} title={r.name}>{r.rule_code} ({r.open})</Link>)}
        </div>
      </div>
      <div className="panel">
        {d.rows.length === 0 ? <div className="empty"><b>No {status === "all" ? "" : status} alerts</b>Rules run on imported data. Import a month, then press “Run rules”.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Rule</th><th>What</th><th>Truck</th><th>Person</th><th>Period</th><th className="num">$ at stake</th><th>Status</th><th>Notes</th></tr></thead>
            <tbody>{d.rows.map((a) => (
              <tr key={a.id}>
                <td><span className={`badge ${a.severity}`}>{a.rule_code}</span></td>
                <td><Link href={`/alerts/${a.id}`}>{a.title}</Link></td>
                <td>{a.truck_id ? <Link href={`/trucks/${a.truck_id}`}>{a.unit_no}</Link> : "—"}</td>
                <td className="muted">{a.full_name ?? "—"}</td>
                <td className="small muted">{date(a.period_start)}</td>
                <td className="num">{a.amount_cents ? money(Math.abs(a.amount_cents)) : ""}</td>
                <td><span className={`badge ${a.status === "open" ? "warn" : "ok"}`}>{a.status}</span></td>
                <td className="small muted">{a.notes || ""}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      <div className="panel mt">
        <h2>Rules</h2>
        <p className="muted small">Thresholds are edited in <Link href="/admin/alert-settings">Admin → Alert rules</Link>.</p>
        <div className="grid g3">{d.rules.map((r) => (
          <div key={r.rule_code} className="small"><span className={`badge ${r.enabled ? "low" : ""}`}>{r.rule_code}</span> {r.name}{!r.enabled && <span className="faint"> (off)</span>}</div>
        ))}</div>
      </div>
    </>
  );
}
