import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { runRules } from "./actions";
import { AlertsTable, type AlertRow } from "./AlertsTable";

export const metadata = { title: "Alerts" };

export default async function Alerts(props: PageProps<"/alerts">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const status = typeof sp.status === "string" ? sp.status : "open";
  const rule = typeof sp.rule === "string" ? sp.rule : "";
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    rows: await q<Omit<AlertRow, "created_at"> & { created_at: Date }>(
      `select a.id, a.rule_code, a.severity, a.title, t.unit_no, t.id truck_id, p.full_name, a.amount_cents, a.status, a.period_start::text, a.created_at,
              (select count(*)::int from alert_notes n where n.alert_id = a.id) notes
         from alerts a left join trucks t on t.id = a.truck_id left join people p on p.id = a.person_id
        where ($1 = 'all' or a.status = $1) and ($2 = '' or a.rule_code = $2) and ${entityCond("a.entity_id", 3)}
        order by a.status = 'open' desc, case a.severity when 'high' then 0 when 'med' then 1 else 2 end, abs(coalesce(a.amount_cents,0)) desc, a.created_at desc limit 500`,
      [status, rule, f.entityId]),
    rules: await q<{ rule_code: string; name: string; enabled: boolean; open: number }>(
      `select r.rule_code, r.name, r.enabled, (select count(*)::int from alerts a where a.rule_code = r.rule_code and a.status = 'open') open
         from alert_rule_settings r order by r.rule_code`),
    saved: await q<{ month: string; cases: number; amount_cents: number; proven_cents: number }>(
      `select month::text, sum(cases)::int cases, sum(amount_cents)::bigint amount_cents, sum(proven_cents)::bigint proven_cents
         from savings_by_month where month > date_trunc('month', current_date) - interval '12 months' group by month order by month desc`),
  }), "alerts.view");

  const serialized: AlertRow[] = d.rows.map((r) => ({ ...r, created_at: r.created_at.toISOString() }));

  return (
    <>
      <PageHeader title="Alerts" entities={d.entities} showMonth={false}>
        {has(d.u, "alerts.create") && (
          <form action={runRules} className="row">
            <input type="month" name="month" defaultValue={f.m} aria-label="Month to check" />
            <button className="primary">Run rules</button>
          </form>
        )}
      </PageHeader>
      <p className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
        Alerts are flags, not accusations. Review the evidence and add a note before closing.
      </p>
      {sp.ran && <div className="success" style={{ marginBottom: 12 }}>{String(sp.ran)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">
          {["open", "explained", "confirmed", "all"].map((s) => (
            <Link key={s} href={href("/alerts", sp, { status: s })} className={status === s ? "on" : ""}>{s}</Link>
          ))}
        </div>
        <div className="seg" style={{ flexWrap: "wrap" }}>
          <Link href={href("/alerts", sp, { rule: null, status })} className={!rule ? "on" : ""}>All rules</Link>
          {d.rules.filter((r) => r.open || r.rule_code === rule).map((r) => (
            <Link key={r.rule_code} href={href("/alerts", sp, { rule: r.rule_code, status })} className={rule === r.rule_code ? "on" : ""} title={r.name}>
              {r.rule_code} ({r.open})
            </Link>
          ))}
        </div>
      </div>
      <div className="panel">
        <AlertsTable rows={serialized} canApprove={has(d.u, "alerts.approve")} />
      </div>
      <div className="panel mt">
        <div className="panel-head"><h2>Money recovered, last 12 months</h2><span className="muted small">recorded on the alert, all companies · no estimates</span></div>
        {d.saved.length === 0 ? <p className="muted small">Nothing yet. Open an alert and record what came back.</p> : (
          <table><thead><tr><th>Month</th><th className="num">Cases</th><th className="num">With proof</th><th className="num">Without proof yet</th></tr></thead>
            <tbody>{d.saved.map((s) => <tr key={s.month}><td>{monthLabel(s.month)}</td><td className="num">{s.cases}</td><td className="num pos">{money(s.proven_cents)}</td><td className="num muted">{money(s.amount_cents - s.proven_cents)}</td></tr>)}
              {d.saved.length > 1 && <tr><td><b>Total</b></td><td className="num">{d.saved.reduce((a, s) => a + s.cases, 0)}</td><td className="num pos"><b>{money(d.saved.reduce((a, s) => a + s.proven_cents, 0))}</b></td><td className="num muted">{money(d.saved.reduce((a, s) => a + s.amount_cents - s.proven_cents, 0))}</td></tr>}</tbody></table>
        )}
      </div>
      <div className="panel mt">
        <div className="panel-head">
          <h2>Rules</h2>
          <span className="row small"><Link href="/admin/alert-exceptions">Exceptions →</Link> <Link href="/admin/alert-settings">Edit thresholds →</Link></span>
        </div>
        <div className="grid g3">
          {d.rules.map((r) => (
            <div key={r.rule_code} className="small">
              <span className={`badge ${r.enabled ? "low" : ""}`}>{r.rule_code}</span> {r.name}
              {!r.enabled && <span className="faint"> (off)</span>}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
