import Link from "next/link";
import { db, has } from "@/lib/auth";
import { money } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import { aiProvider } from "@/lib/ai/agent";
import { dismissInsight, reopenInsight } from "./actions";
import { Summary } from "./Summary";
import { FindingsList, ForecastTable, TruckPerfTable, TruckRoiTable, type ForecastRow, type InsightFinding, type TruckPerfRow, type TruckRoiRow } from "./InsightsClient";

export const metadata = { title: "Insights" };

const CAT: Record<string, string> = { fuel: "Fuel", cost: "Costs", profit: "Profit", fleet: "Fleet", maintenance: "Maintenance" };

export default async function Insights(props: PageProps<"/insights">) {
  const sp = await props.searchParams;
  const tab = typeof sp.tab === "string" ? sp.tab : "findings";
  const days = sp.days === "90" ? 90 : 30;
  const closed = sp.show === "closed";
  const d = await db(async (q, u) => ({
    u,
    findings: tab === "findings" ? await q<Omit<InsightFinding, "first_seen"> & { first_seen: Date }>(
      `select id, kind, category, severity, title, body, amount_cents, is_estimate, link, status, note, first_seen, evidence from insights
        where ($1 and status <> 'open') or (not $1 and status = 'open')
        order by case severity when 'high' then 0 when 'warn' then 1 else 2 end, coalesce(amount_cents, 0) desc, first_seen desc limit 200`, [closed]) : [],
    perf: tab === "trucks" ? await q<TruckPerfRow>(
      `select truck_id, unit_no, loads, revenue_cents::bigint revenue_cents, profit_cents::bigint profit_cents,
              loaded_miles::float8 loaded_miles, deadhead_miles::float8 deadhead_miles, deadhead_pct::float8 deadhead_pct,
              busy_days, utilization_pct::float8 utilization_pct, profit_per_day_cents::bigint profit_per_day_cents,
              revenue_per_mile_cents, on_time_pct::float8 on_time_pct, stops_measured
         from app.truck_performance_cached($1) order by profit_per_day_cents desc nulls last`, [days]) : [],
    forecast: tab === "maintenance" ? await q<ForecastRow>(
      "select plan_id, truck_id, unit_no, title, status, miles_left::float8 miles_left, days_left, miles_per_day::float8 miles_per_day, miles_source, est_due_on::text from maintenance_forecast order by est_due_on nulls last, unit_no") : [],
    intervals: tab === "maintenance" ? await q<{ kind: string; intervals: number; avg_days: number | null }>("select kind, intervals, avg_days::float8 avg_days from repair_intervals where intervals > 0 order by avg_days") : [],
    roi: tab === "roi" ? await q<TruckRoiRow>(
      `select t.id truck_id, t.unit_no, t.year, t.make, t.ownership,
              coalesce(sum(p.gross_cents), 0)::bigint gross_cents,
              coalesce(sum(p.truck_net_cents), 0)::bigint net_cents,
              coalesce(sum(p.repairs_cents), 0)::bigint repairs_cents,
              coalesce((select sum(sr.cost_cents) from service_records sr where sr.truck_id = t.id and sr.opened_on >= current_date - 365), 0)::bigint service_cost_cents,
              coalesce((select sum(coalesce(sr.closed_on, current_date) - sr.opened_on + 1) from service_records sr where sr.truck_id = t.id and sr.opened_on >= current_date - 365), 0)::int downtime_days,
              coalesce(sum(p.miles), 0)::float8 miles,
              (select count(*)::int from maintenance_forecast mf where mf.truck_id = t.id and mf.status = 'overdue') overdue_plans
         from trucks t
         left join truck_month_pnl_alloc p on p.truck_id = t.id and p.month >= date_trunc('month', current_date - interval '11 months')::date
        where t.active
        group by t.id, t.unit_no, t.year, t.make, t.ownership
        order by repairs_cents desc, downtime_days desc, t.unit_no`) : [],
    counts: await q<{ category: string; n: number; cents: number }>("select category, count(*)::int n, coalesce(sum(amount_cents), 0)::bigint cents from insights where status = 'open' group by 1"),
  }), "dashboard.view", "reports.view", "finance.view", "maintenance.view");
  const canMoney = has(d.u, "finance.view", "dashboard.view");
  const tabs: [string, string][] = [["findings", "Findings"], ["trucks", "Truck performance"], ["maintenance", "Maintenance forecast"], ["roi", "Keep vs. Replace ROI"], ["summary", "Month summary"]];
  const serializedFindings: InsightFinding[] = d.findings.map((f) => ({ ...f, first_seen: f.first_seen.toISOString() }));

  return (
    <>
      <LiveRefresh topics={["insights"]} wait={3000} />
      <PageHeader title="Insights" showFilters={false} />
      <p className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
        Found by ABN&apos;s own math (trends, statistics and rules) — no AI guessing. Amounts marked “estimate” are not final.
      </p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      <div className="row" style={{ marginBottom: 12, gap: 8, flexWrap: "wrap" }}>
        <div className="seg">{tabs.map(([k, l]) => <Link key={k} href={`/insights?tab=${k}`} className={tab === k ? "on" : ""}>{l}</Link>)}</div>
        <span className="spacer" />
        {d.counts.map((c) => <span key={c.category} className="badge font-mono">{CAT[c.category] ?? c.category}: {c.n}{canMoney && c.cents ? ` · ${money(Number(c.cents))}` : ""}</span>)}
      </div>

      {tab === "findings" && (
        <div className="panel">
          <div className="row" style={{ marginBottom: 10 }}>
            <div className="seg small">
              <Link href="/insights" className={!closed ? "on" : ""}>Open</Link>
              <Link href="/insights?show=closed" className={closed ? "on" : ""}>Dismissed / resolved</Link>
            </div>
          </div>
          <FindingsList
            findings={serializedFindings}
            canMoney={canMoney}
            closed={closed}
            dismissAction={dismissInsight}
            reopenAction={reopenInsight}
          />
        </div>
      )}

      {tab === "trucks" && (
        <div className="panel">
          <div className="row" style={{ marginBottom: 10 }}>
            <div className="seg small">
              <Link href="/insights?tab=trucks" className={days === 30 ? "on" : ""}>Last 30 days</Link>
              <Link href="/insights?tab=trucks&days=90" className={days === 90 ? "on" : ""}>Last 90 days</Link>
            </div>
            <span className="spacer" />
            <span className="small faint">Best earners first. Profit after driver pay, load expenses and fuel (estimate until paid).</span>
          </div>
          <TruckPerfTable rows={d.perf} canMoney={canMoney} days={days} />
          <p className="small faint mt">Empty miles: straight line × 1.18 between one load&apos;s last delivery and the next load&apos;s first pickup (when both places are known).</p>
        </div>
      )}

      {tab === "maintenance" && (
        <div className="grid g2" style={{ gridTemplateColumns: "minmax(0,2fr) minmax(240px,1fr)" }}>
          <div className="panel">
            <div className="panel-head"><h2>When service will be due (estimate)</h2></div>
            <ForecastTable rows={d.forecast} />
          </div>
          <div className="panel">
            <h2>How long repairs last</h2>
            <p className="small muted mt">Average days between the same kind of repair on the same truck (your history).</p>
            {d.intervals.length === 0 ? <p className="small faint mt">Not enough repair history yet.</p> : (
              <table className="mt">
                <tbody>{d.intervals.map((r) => (
                  <tr key={r.kind}><td>{r.kind.replace(/_/g, " ")}</td><td className="num">{r.avg_days} days</td><td className="small faint">{r.intervals} repeats</td></tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === "summary" && (
        <div className="panel">
          <h2>This month in plain words</h2>
          <p className="small muted mt">The local AI writes from figures ABN already computed (month totals, best and worst trucks, open findings). It runs on this server — nothing leaves the building.</p>
          <Summary enabled={Boolean(aiProvider().provider)} />
        </div>
      )}

      {tab === "roi" && (
        <div className="panel">
          <div className="panel-head">
            <h2>Truck Keep vs. Replace ROI (trailing 12 months)</h2>
            <span className="muted small">Repair ¢/mi · shop downtime days · overdue PMs · net contribution</span>
          </div>
          <TruckRoiTable rows={d.roi} canMoney={canMoney} />
        </div>
      )}
    </>
  );
}
