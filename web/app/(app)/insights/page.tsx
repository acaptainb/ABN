import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, money, moneyExact, num } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import { aiProvider } from "@/lib/ai/agent";
import { dismissInsight, reopenInsight } from "./actions";
import { Summary } from "./Summary";

export const metadata = { title: "Insights" };

const CAT: Record<string, string> = { fuel: "Fuel", cost: "Costs", profit: "Profit", fleet: "Fleet", maintenance: "Maintenance" };
const SEV: Record<string, [string, string]> = { high: ["high", "Urgent"], warn: ["med", "Check"], info: ["", "Info"] };

export default async function Insights(props: PageProps<"/insights">) {
  const sp = await props.searchParams;
  const tab = typeof sp.tab === "string" ? sp.tab : "findings";
  const days = sp.days === "90" ? 90 : 30;
  const closed = sp.show === "closed";
  const d = await db(async (q, u) => ({
    u,
    findings: tab === "findings" ? await q<{ id: number; category: string; severity: string; title: string; body: string | null; amount_cents: number | null;
      is_estimate: boolean; link: string | null; status: string; note: string | null; first_seen: Date; evidence: Record<string, unknown> }>(
      `select id, category, severity, title, body, amount_cents, is_estimate, link, status, note, first_seen, evidence from insights
        where ($1 and status <> 'open') or (not $1 and status = 'open')
        order by case severity when 'high' then 0 when 'warn' then 1 else 2 end, coalesce(amount_cents, 0) desc, first_seen desc limit 200`, [closed]) : [],
    perf: tab === "trucks" ? await q<{ truck_id: number; unit_no: string; loads: number; revenue_cents: number; profit_cents: number | null; loaded_miles: number;
      deadhead_miles: number; deadhead_pct: number | null; busy_days: number; utilization_pct: number; profit_per_day_cents: number | null;
      revenue_per_mile_cents: number | null; on_time_pct: number | null; stops_measured: number }>(
      "select * from app.truck_performance($1) order by profit_per_day_cents desc nulls last", [days]) : [],
    forecast: tab === "maintenance" ? await q<{ plan_id: number; truck_id: number; unit_no: string; title: string; status: string; miles_left: number | null;
      days_left: number | null; miles_per_day: number | null; miles_source: string | null; est_due_on: string | null }>(
      "select plan_id, truck_id, unit_no, title, status, miles_left, days_left, miles_per_day, miles_source, est_due_on from maintenance_forecast order by est_due_on nulls last, unit_no") : [],
    intervals: tab === "maintenance" ? await q<{ kind: string; intervals: number; avg_days: number | null }>("select * from repair_intervals where intervals > 0 order by avg_days") : [],
    counts: await q<{ category: string; n: number; cents: number }>("select category, count(*)::int n, coalesce(sum(amount_cents), 0)::bigint cents from insights where status = 'open' group by 1"),
  }), "dashboard.view", "reports.view", "finance.view", "maintenance.view");
  const canMoney = has(d.u, "finance.view", "dashboard.view");
  const tabs: [string, string][] = [["findings", "Findings"], ["trucks", "Truck performance"], ["maintenance", "Maintenance forecast"], ["summary", "Month summary"]];
  return (
    <>
      <LiveRefresh topics={["insights"]} wait={3000} />
      <PageHeader title="Insights" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}>Found by ABN&apos;s own math (trends, statistics and rules) — no AI guessing. Amounts marked “estimate” are not final.</p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      <div className="row" style={{ marginBottom: 12, gap: 8, flexWrap: "wrap" }}>
        <div className="seg">{tabs.map(([k, l]) => <a key={k} href={`/insights?tab=${k}`} className={tab === k ? "on" : ""}>{l}</a>)}</div>
        <span className="spacer" />
        {d.counts.map((c) => <span key={c.category} className="badge">{CAT[c.category] ?? c.category}: {c.n}{canMoney && c.cents ? ` · ${money(c.cents)}` : ""}</span>)}
      </div>

      {tab === "findings" && (
        <div className="panel">
          <div className="row" style={{ marginBottom: 8 }}>
            <div className="seg small"><a href="/insights" className={!closed ? "on" : ""}>Open</a><a href="/insights?show=closed" className={closed ? "on" : ""}>Dismissed / resolved</a></div>
          </div>
          {d.findings.length === 0 ? <div className="empty"><b>{closed ? "Nothing closed yet" : "Nothing unusual right now"}</b>ABN re-checks every 30 minutes as new loads, fuel, bank and repair data arrive.</div> : (
            <div className="stack" style={{ gap: 0 }}>{d.findings.map((x) => (
              <div key={x.id} className="insight-row">
                <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
                  <span className={`badge ${SEV[x.severity]?.[0] ?? ""}`}>{SEV[x.severity]?.[1]}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div><b>{x.title}</b> <span className="small faint">· {CAT[x.category]} · since {date(x.first_seen)}</span></div>
                    {x.body && <div className="small muted">{x.body}</div>}
                    {canMoney && x.amount_cents ? <div className="small">At stake: <b>{moneyExact(x.amount_cents)}</b>{x.is_estimate ? <span className="faint"> (estimate)</span> : ""}</div> : null}
                    {x.note && <div className="small faint">Note: {x.note}</div>}
                    <details className="small faint"><summary>Evidence</summary><pre style={{ whiteSpace: "pre-wrap", fontSize: 11 }}>{JSON.stringify(x.evidence, null, 1).slice(0, 3000)}</pre></details>
                  </div>
                  <div className="stack" style={{ gap: 6, alignItems: "flex-end" }}>
                    {x.link && <Link className="btn small" href={x.link}>Open</Link>}
                    {x.status === "open" ? (
                      <form action={dismissInsight.bind(null, x.id)} className="row" style={{ gap: 4 }}>
                        <input name="note" placeholder="Why? (optional)" aria-label="Reason" style={{ width: 130 }} /><button className="small">Dismiss</button>
                      </form>
                    ) : <form action={reopenInsight.bind(null, x.id)}><button className="small">{x.status === "resolved" ? "resolved · reopen" : "reopen"}</button></form>}
                  </div>
                </div>
              </div>))}</div>
          )}
        </div>
      )}

      {tab === "trucks" && (
        <div className="panel">
          <div className="row" style={{ marginBottom: 8 }}>
            <div className="seg small"><a href="/insights?tab=trucks" className={days === 30 ? "on" : ""}>Last 30 days</a><a href="/insights?tab=trucks&days=90" className={days === 90 ? "on" : ""}>Last 90 days</a></div>
            <span className="spacer" /><span className="small faint">Best earners first. Profit after driver pay, load expenses and fuel (estimate until paid).</span>
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th>Truck</th><th className="num">Loads</th>{canMoney && <><th className="num">Profit / day</th><th className="num">Profit</th><th className="num">Rev / mile</th></>}
              <th className="num">Loaded mi</th><th className="num">Empty mi</th><th className="num">Empty %</th><th className="num">Days working</th><th className="num">On time</th></tr></thead>
            <tbody>{d.perf.map((t) => (
              <tr key={t.truck_id}><td><Link href={`/trucks/${t.truck_id}`}>{t.unit_no}</Link></td><td className="num">{t.loads}</td>
                {canMoney && <><td className={`num ${(t.profit_per_day_cents ?? 0) < 0 ? "neg" : ""}`}><b>{t.profit_per_day_cents != null ? moneyExact(t.profit_per_day_cents) : "—"}</b></td>
                  <td className={`num ${(t.profit_cents ?? 0) < 0 ? "neg" : ""}`}>{t.profit_cents != null ? money(t.profit_cents) : "—"}</td>
                  <td className="num">{t.revenue_per_mile_cents != null ? `$${(t.revenue_per_mile_cents / 100).toFixed(2)}` : "—"}</td></>}
                <td className="num">{num(t.loaded_miles)}</td><td className="num">{num(t.deadhead_miles)}</td><td className="num">{t.deadhead_pct != null ? `${t.deadhead_pct}%` : "—"}</td>
                <td className="num">{t.busy_days} / {days} <span className="faint">({t.utilization_pct}%)</span></td>
                <td className="num">{t.on_time_pct != null ? `${t.on_time_pct}%` : "—"}<span className="faint small"> {t.stops_measured ? `(${t.stops_measured})` : ""}</span></td></tr>))}</tbody>
          </table></div>
          <p className="small faint mt">Empty miles: straight line × 1.18 between one load&apos;s last delivery and the next load&apos;s first pickup (when both places are known).</p>
        </div>
      )}

      {tab === "maintenance" && (
        <div className="grid g2" style={{ gridTemplateColumns: "minmax(0,2fr) minmax(240px,1fr)" }}>
          <div className="panel">
            <h2>When service will be due (estimate)</h2>
            <div className="table-wrap"><table className="mt">
              <thead><tr><th>Truck</th><th>Service</th><th className="num">Miles / day</th><th className="num">Left</th><th>Estimated due</th></tr></thead>
              <tbody>{d.forecast.map((x) => (
                <tr key={x.plan_id}><td><Link href={`/maintenance?truck=${x.truck_id}`}>{x.unit_no}</Link></td><td>{x.title}</td>
                  <td className="num small">{x.miles_per_day != null ? `${num(x.miles_per_day)} (${x.miles_source === "gps" ? "GPS" : "loads"})` : "—"}</td>
                  <td className="num small">{[x.miles_left != null && `${num(Math.round(x.miles_left))} mi`, x.days_left != null && `${x.days_left} d`].filter(Boolean).join(" · ") || "—"}</td>
                  <td className={x.status === "overdue" ? "neg" : ""}>{x.status === "overdue" ? "overdue now" : x.est_due_on ? date(x.est_due_on) : "—"}</td></tr>))}</tbody>
            </table></div>
          </div>
          <div className="panel">
            <h2>How long repairs last</h2>
            <p className="small muted">Average days between the same kind of repair on the same truck (your history). Grows more useful as service records build up.</p>
            {d.intervals.length === 0 ? <p className="small faint">Not enough repair history yet.</p> : (
              <table className="mt"><tbody>{d.intervals.map((r) => <tr key={r.kind}><td>{r.kind.replace(/_/g, " ")}</td><td className="num">{r.avg_days} days</td><td className="small faint">{r.intervals} repeats</td></tr>)}</tbody></table>)}
          </div>
        </div>
      )}

      {tab === "summary" && (
        <div className="panel">
          <h2>This month in plain words</h2>
          <p className="small muted">The local AI writes from figures ABN already computed (month totals, best and worst trucks, open findings). It runs on this server — nothing leaves the building.</p>
          <Summary enabled={Boolean(aiProvider().provider)} />
        </div>
      )}
    </>
  );
}
