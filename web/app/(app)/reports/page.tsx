import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, moneyExact, monthLabel } from "@/lib/format";
import { BUDGET_BUCKETS } from "@/lib/admin-config";
import { PageHeader } from "@/components/PageHeader";
import {
  BridgeTable,
  BrokerScorecardTable,
  CsvButton,
  IftaEntityTable,
  IftaTable,
  OnTimeTable,
  PnlTable,
  ProfitReportTable,
  ScorecardTable,
  UnmatchedTable,
  YtdPayTable,
  type BridgeRow,
  type BrokerScoreRow,
  type DriverScoreRow,
  type IftaEntityRow,
  type IftaRow,
  type OnTimeReportRow,
  type PnlReportRow,
  type ProfitReportRow,
  type UnmatchedLoadRow,
  type YtdPayRow,
} from "./ReportsTables";
import { ScheduledReportsPanel, type ScheduledReportRow } from "./ScheduledReportsPanel";

export const metadata = { title: "Reports" };

export default async function Reports(props: PageProps<"/reports">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const rawR = typeof sp.r === "string" ? sp.r : "";
  const year = f.month.slice(0, 4);
  const d = await db(async (q, u) => {
    const canMoneyReports = has(u, "reports.view", "finance.view");
    const r = rawR || (canMoneyReports ? "pnl" : "scheduled");
    return {
    u,
    canMoneyReports,
    r,
    entities: await entitiesQ(q),
    pnl: canMoneyReports && r === "pnl" ? await q<PnlReportRow>(
      `select e.short_name, p.month::text, p.gross_cents, p.net_cents, p.overhead_cents from entity_month_pnl p join entities e on e.id = p.entity_id
        where extract(year from p.month) = $1 and ${entityCond("p.entity_id", 2)} order by p.month desc, e.id`, [Number(year), f.entityId]) : [],
    budget: canMoneyReports && r === "budget" ? await q<{ company: string; entity_id: number; bucket: string; budget_cents: number; actual_cents: number; left_cents: number; used_pct: number | null; expected_cents: number }>(
      `select company, entity_id, bucket, budget_cents, actual_cents, left_cents, used_pct::float8, expected_cents from budget_vs_actual
        where month = $1 and ${entityCond("entity_id", 2)} order by entity_id, bucket <> 'revenue', budget_cents desc, bucket`, [f.month, f.entityId]) : [],
    cash: canMoneyReports && r === "cash" ? await q<{ short_name: string; booked_cents: number; cash_cents: number; uncollected_cents: number }>(
      `select e.short_name, c.booked_cents, c.cash_cents, c.uncollected_cents from cash_vs_booked c join entities e on e.id = c.entity_id
        where c.month = $1 and ${entityCond("c.entity_id", 2)}`, [f.month, f.entityId]) : [],
    bridge: canMoneyReports && r === "bridge" ? await q<BridgeRow>(
      `select e.short_name, b.month::text, b.booked_cents, b.in_transit_start_cents, b.in_transit_end_cents, b.in_transit_end_loads,
              b.delivered_cents, b.cash_cents, b.receivable_change_cents
         from month_in_transit_bridge b join entities e on e.id = b.entity_id
        where extract(year from b.month) = $1 and ${entityCond("b.entity_id", 2)}
        order by b.month desc, e.id`, [Number(year), f.entityId]) : [],
    brokers: canMoneyReports && r === "brokers" ? await q<BrokerScoreRow>(
      `select customer_id, name, mc, payment_terms_days, fmcsa_status, loads, revenue_cents, invoices, invoices_paid,
              avg_days_to_pay::float8, avg_days_late::float8, paid_on_time_pct::float8, open_cents, overdue_cents,
              short_pay_loads, short_pay_cents
         from broker_scorecard order by revenue_cents desc`) : [],
    ytd: canMoneyReports && has(u, "settlements.view") && r === "ytd" ? await q<YtdPayRow>(
      `select company, person_id, full_name, role, employment_type, address, settlements, pay_cents, additions_cents, deductions_cents, net_cents
         from contractor_year
        where year = $1 and ${entityCond("entity_id", 2)}
        order by company, full_name, person_id`, [Number(year), f.entityId]) : [],
    notPaid: canMoneyReports && has(u, "settlements.view") && r === "ytd" ? (await q<{ settlements: number; net_cents: number }>(
      `select count(*)::int settlements, coalesce(sum(net_cents), 0)::bigint net_cents
         from settlements
        where status = 'approved' and extract(year from period_end) = $1 and ${entityCond("entity_id", 2)}`,
      [Number(year), f.entityId]))[0] : { settlements: 0, net_cents: 0 },
    profit: canMoneyReports && ["loads", "drivers", "customers", "lanes"].includes(r) ? await q<ProfitReportRow>(
      r === "loads" ? `select lp.load_id::text key, lp.load_number || ' · ' || coalesce(lp.origin_city,'') || ' → ' || coalesce(lp.dest_city,'') label, '/dispatch/loads/' || lp.load_id href,
                              1 n, lp.revenue_cents revenue, lp.pay_cents pay, lp.expense_cents expenses, lp.fuel_share_cents fuel, lp.loaded_miles::float8 miles,
                              (lp.revenue_status = 'estimated')::int est
                         from load_profit lp where lp.month = $1 and ${entityCond("lp.entity_id", 2)} order by (lp.revenue_cents - lp.pay_cents - lp.expense_cents - lp.fuel_share_cents) limit 300`
      : `select ${r === "drivers" ? "coalesce(p.full_name, 'No driver')" : r === "customers" ? "coalesce(c.name, 'No customer')" : "coalesce(lp.origin_state,'?') || ' → ' || coalesce(lp.dest_state,'?')"} label,
                ${r === "drivers" ? "lp.person_id::text" : r === "customers" ? "lp.customer_id::text" : "coalesce(lp.origin_state,'?') || coalesce(lp.dest_state,'?')"} key,
                ${r === "drivers" ? "case when lp.person_id is null then null else '/people/' || lp.person_id end" : "null"} href,
                count(*)::int n, sum(lp.revenue_cents)::bigint revenue, sum(lp.pay_cents)::bigint pay, sum(lp.expense_cents)::bigint expenses,
                sum(lp.fuel_share_cents)::bigint fuel, sum(lp.loaded_miles)::float8 miles, sum((lp.revenue_status = 'estimated')::int)::int est
           from load_profit lp left join people p on p.id = lp.person_id left join customers c on c.id = lp.customer_id
          where lp.month = $1 and ${entityCond("lp.entity_id", 2)} group by 1, 2, 3
          order by sum(lp.revenue_cents - lp.pay_cents - lp.expense_cents - lp.fuel_share_cents) limit 300`, [f.month, f.entityId]) : [],
    ifta: canMoneyReports && r === "ifta" ? await q<IftaRow>(
      "select state, miles::float8, gallons::float8, gps_miles::float8 from ifta_by_state where quarter = date_trunc('quarter', $1::date)::date order by state", [f.month]) : [],
    iftaEntity: canMoneyReports && r === "ifta" ? await q<IftaEntityRow>(
      `select entity, usdot, state, miles::float8, gallons::float8, gps_miles::float8 from ifta_by_entity
        where quarter = date_trunc('quarter', $1::date)::date and ${entityCond("entity_id", 2)}
        order by entity nulls last, state`, [f.month, f.entityId]) : [],
    unmatched: canMoneyReports ? await q<UnmatchedLoadRow>(
      `select l.id, l.trip_id, l.pu_date::text, l.dispatched_name, l.revenue_cents, t.unit_no from q_unmatched_loads l left join trucks t on t.id = l.truck_id order by l.pu_date desc limit 200`) : [],
    ontime: r === "ontime" ? await q<OnTimeReportRow>(
      `select coalesce(f.name || ' (' || f.city || ', ' || f.state || ')', nullif(s.facility,'') || ' (' || s.city || ', ' || s.state || ')', s.city || ', ' || s.state) key,
              coalesce(f.name || ' (' || f.city || ', ' || f.state || ')', nullif(s.facility,'') || ' (' || s.city || ', ' || s.state || ')', s.city || ', ' || s.state) label,
              count(*)::int stops,
              count(*) filter (where s.result in ('on_time','early'))::int on_time,
              count(*) filter (where s.result = 'late')::int late,
              round((100.0 * count(*) filter (where s.result in ('on_time','early')) / nullif(count(*) filter (where s.result is not null), 0))::numeric, 1)::float8 on_time_pct,
              avg(s.late_min) filter (where s.result = 'late')::float8 avg_late_min,
              avg(extract(epoch from (coalesce(s.departed_at, now()) - s.arrived_at)) / 60.0)::float8 avg_dwell_min,
              count(*) filter (where extract(epoch from (coalesce(s.departed_at, now()) - s.arrived_at)) >= 7200)::int detention_stops
         from load_stops s
         join loads l on l.id = s.load_id
         left join facilities f on f.id = s.facility_id
        where l.pu_date between $1 and $2 and s.arrived_at is not null and ${entityCond("l.entity_id", 3)}
        group by 1, 2
        order by stops desc limit 200`, [f.month, f.monthEnd, f.entityId]) : [],
    scorecard: canMoneyReports && r === "scorecard" ? await q<DriverScoreRow>(
      `select p.id person_id, p.full_name, p.role,
              count(distinct l.id)::int loads,
              coalesce(sum(l.revenue_cents), 0)::bigint revenue_cents,
              coalesce(sum(l.loaded_miles), 0)::float8 loaded_miles,
              round((100.0 * count(s.id) filter (where s.result in ('on_time','early')) / nullif(count(s.id) filter (where s.result is not null), 0))::numeric, 1)::float8 on_time_pct,
              avg(extract(epoch from (pod.first_pod - l.delivered_at)) / 3600.0) filter (where l.delivered_at is not null and pod.first_pod >= l.delivered_at)::float8 avg_pod_hours,
              (select count(*)::int from alerts al where al.person_id = p.id and al.status = 'open') open_alerts
         from people p
         left join loads l on l.person_id = p.id and l.pu_date between ($1::date - interval '90 days') and $2 and l.dispatch_status <> 'cancelled' and ${entityCond("l.entity_id", 3)}
         left join load_stops s on s.load_id = l.id and s.arrived_at is not null
         left join lateral (
           select min(d.created_at) first_pod from documents d where d.load_id = l.id and d.doc_type = 'pod' and not d.archived
         ) pod on true
        where p.active and p.role in ('driver','owner') and ${entityCond("p.entity_id", 3)}
        group by p.id, p.full_name, p.role
        order by revenue_cents desc, loads desc`, [f.month, f.monthEnd, f.entityId]) : [],
    scheduled: r === "scheduled" ? await q<Omit<ScheduledReportRow, "created_at"> & { created_at: Date }>(
      `select id, kind, period_start::text, period_end::text, title, summary, content, created_at
         from scheduled_reports order by created_at desc, id desc limit 100`) : [],
    };
  }, "reports.view", "dispatch.view", "finance.view");
  const { r } = d;
  const tabs: [string, string][] = d.canMoneyReports
    ? [
        ["pnl", "Monthly P&L"], ["budget", "Budget"], ["scheduled", "Scheduled"], ["bridge", "In-Transit Bridge"], ["brokers", "Broker Scorecard"],
        ["ontime", "On-Time & Dwell"], ["scorecard", "Driver Scorecard"],
        ["loads", "Profit by load"], ["drivers", "By driver"], ["customers", "By customer"], ["lanes", "By lane"],
        ["ifta", "IFTA"], ["qb", "QuickBooks"], ["cash", "Cash vs. booked"], ["ytd", "YTD pay (1099)"],
        ["cpa", "CPA export"], ["unmatched", `Unmatched loads (${d.unmatched.length})`],
      ]
    : [["scheduled", "Scheduled"], ["ontime", "On-Time & Dwell"]];

  const iftaMiles = d.ifta.reduce((a, x) => a + Number(x.miles), 0);
  const iftaGal = d.ifta.reduce((a, x) => a + Number(x.gallons), 0);
  const iftaMpg = iftaGal ? iftaMiles / iftaGal : null;

  return (
    <>
      <PageHeader title="Reports" entities={d.entities} />
      <nav className="tabs">{tabs.map(([k, l]) => <Link key={k} href={href("/reports", sp, { r: k })} className={r === k ? "on" : ""}>{l}</Link>)}</nav>
      {r === "pnl" && (
        <div className="panel">
          <div className="panel-head"><h2>P&amp;L by company, {year}</h2><a className="btn small" href={`/api/reports?type=pnl&year=${year}${f.entityId ? `&co=${f.entityId}` : ""}`}>Download CSV</a></div>
          <PnlTable rows={d.pnl} />
        </div>
      )}
      {r === "budget" && (
        <div className="panel">
          <div className="panel-head">
            <h2>Budget vs. actual · {monthLabel(f.month)}</h2>
            <div className="row">{has(d.u, "finance.edit", "finance.create") && <Link className="btn small" href="/admin/budgets">Set budgets</Link>}<CsvButton filename={`budget-${f.m}.csv`} rows={d.budget} /></div>
          </div>
          {d.budget.length === 0 ? <div className="empty"><b>No budgets for this month</b>Set a monthly amount per company and cost type under <Link href="/admin/budgets">Admin → Budgets</Link>.</div> : (
            <>
              <div className="table-wrap"><table>
                <thead><tr><th>Company</th><th>Type</th><th className="num">Budget</th><th className="num">So far</th><th className="num">Used</th><th className="num">Left</th><th className="num">By month end</th></tr></thead>
                <tbody>{d.budget.map((b) => {
                  // for revenue more is better; for a cost, less
                  const income = b.bucket === "revenue", bad = income ? b.expected_cents < b.budget_cents : b.expected_cents > b.budget_cents;
                  return (
                    <tr key={`${b.entity_id}:${b.bucket}`}>
                      <td>{b.company}</td><td>{BUDGET_BUCKETS.find((x) => x.value === b.bucket)?.label ?? b.bucket}</td>
                      <td className="num">{money(b.budget_cents)}</td><td className="num">{money(b.actual_cents)}</td>
                      <td className="num">{b.used_pct == null ? "—" : `${b.used_pct}%`}</td>
                      <td className={`num ${!income && b.left_cents < 0 ? "neg" : ""}`}>{money(b.left_cents)}</td>
                      <td className={`num ${bad ? "neg" : "pos"}`}>{money(b.expected_cents)}</td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
              <p className="small faint mt">“By month end” carries fuel, pay and revenue on at the current pace from the 5th of the month. Other costs count as they are, because a bill like rent comes once.</p>
            </>
          )}
        </div>
      )}
      {r === "scheduled" && (
        <div className="panel">
          <div className="panel-head">
            <h2>Scheduled Reports</h2>
            <span className="muted small">Daily ops, weekly money, month close checklist, and quarterly IFTA</span>
          </div>
          <ScheduledReportsPanel rows={d.scheduled.map((s) => ({ ...s, created_at: s.created_at.toISOString() }))} />
        </div>
      )}
      {r === "bridge" && (
        <div className="panel">
          <div className="panel-head">
            <h2>Month-End In-Transit Bridge, {year}</h2>
            <div className="row"><span className="muted small">Booked + Transit Start − Transit End = Delivered − Cash = AR Change</span><CsvButton filename={`in-transit-bridge-${year}.csv`} rows={d.bridge} /></div>
          </div>
          <BridgeTable rows={d.bridge} />
        </div>
      )}
      {r === "brokers" && (
        <div className="panel">
          <div className="panel-head">
            <h2>Broker Payment Scorecard (last 365 days)</h2>
            <div className="row"><span className="muted small">FMCSA authority · avg days to pay · short-pay leakage</span><CsvButton filename="broker-scorecard.csv" rows={d.brokers} /></div>
          </div>
          <BrokerScorecardTable rows={d.brokers} />
        </div>
      )}
      {r === "ontime" && (
        <div className="panel">
          <div className="panel-head">
            <h2>On-Time Performance &amp; Facility Dwell · {monthLabel(f.month)}</h2>
            <CsvButton filename={`ontime-dwell-${f.month}.csv`} rows={d.ontime} />
          </div>
          <OnTimeTable rows={d.ontime} />
        </div>
      )}
      {r === "scorecard" && (
        <div className="panel">
          <div className="panel-head">
            <h2>Driver &amp; Owner Scorecard (90d trailing)</h2>
            <CsvButton filename={`driver-scorecard-${f.month}.csv`} rows={d.scorecard} />
          </div>
          <ScorecardTable rows={d.scorecard} />
        </div>
      )}
      {["loads", "drivers", "customers", "lanes"].includes(r) && (
        <div className="panel">
          <div className="panel-head">
            <h2>{tabs.find((t) => t[0] === r)?.[1]} · {monthLabel(f.month)}</h2>
            <div className="row"><span className="muted small">sortable · pay by pay terms · fuel shared by miles</span><CsvButton filename={`profit-${r}-${f.month}.csv`} rows={d.profit} /></div>
          </div>
          <ProfitReportTable rows={d.profit} kind={r as "loads" | "drivers" | "customers" | "lanes"} />
        </div>
      )}
      {r === "ifta" && (
        <div className="stack">
          <div className="panel">
            <div className="panel-head"><h2>IFTA by Company / USDOT — quarter of {monthLabel(f.month)}</h2><a className="btn small" href={`/api/reports?type=ifta&q=${f.month}`}>Download CSV</a></div>
            <p className="muted small mb-3">
              Filed per LLC / USDOT using tractor diesel gallons only (excluding reefer &amp; DEF). Days without an ELD report are filled from GPS (labeled <b>from GPS</b>; <b>ZZ</b> = outside US).
            </p>
            <IftaEntityTable rows={d.iftaEntity} />
          </div>
          <div className="panel">
            <div className="panel-head"><h2>IFTA Fleet Summary by State</h2><span className="font-mono small text-zinc-300">{Math.round(iftaMiles).toLocaleString()} mi · {iftaGal.toFixed(1)} tractor gal · {iftaMpg ? iftaMpg.toFixed(2) : "—"} MPG</span></div>
            <IftaTable rows={d.ifta} fleetMpg={iftaMpg} />
          </div>
        </div>
      )}
      {r === "qb" && (
        <div className="panel">
          <h2>QuickBooks export</h2>
          <p className="muted small mt">CSV files QuickBooks Online can import (3-column bank format, invoices, and customer payments).</p>
          <form action="/api/reports" className="row mt">
            <select name="type" aria-label="What to export"><option value="qb_bank">Bank & card transactions (by category)</option><option value="qb_invoices">Invoices</option><option value="qb_payments">Customer payments</option></select>
            {f.entityId && <input type="hidden" name="co" value={f.entityId} />}
            <input type="date" name="from" defaultValue={`${year}-01-01`} aria-label="From" /><input type="date" name="to" defaultValue={`${year}-12-31`} aria-label="To" />
            <button className="primary">Download CSV</button>
          </form>
        </div>
      )}
      {r === "cash" && (
        <div className="panel">
          <h2>Revenue earned vs. cash received · {monthLabel(f.month)}</h2>
          <p className="muted small mt">Booked = loads picked up this month. Cash = deposits categorized as Revenue.</p>
          {d.cash.length === 0 ? <p className="muted small mt">No data.</p> : (
            <table className="mt"><thead><tr><th>Company</th><th className="num">Booked</th><th className="num">Cash in</th><th className="num">Not yet received</th></tr></thead>
              <tbody>{d.cash.map((c) => <tr key={c.short_name}><td>{c.short_name}</td><td className="num">{money(c.booked_cents)}</td><td className="num">{money(c.cash_cents)}</td><td className={`num ${c.uncollected_cents > 0 ? "neg" : ""}`}>{money(c.uncollected_cents)}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
      {r === "ytd" && (
        <div className="panel">
          <div className="panel-head">
            <div>
              <h2>Contractor pay (1099), {year}</h2>
              <p className="muted small" style={{ marginTop: 2 }}>
                Paid in the year, by payment date. Your accountant decides which column goes on the form.
              </p>
            </div>
            <a className="btn small" href={`/api/insights/contractors?year=${year}&format=csv`}>Download CSV</a>
          </div>
          {d.notPaid.settlements > 0 && (
            <div className="notice small mb-3">
              {d.notPaid.settlements} approved settlement{d.notPaid.settlements === 1 ? "" : "s"} ({moneyExact(d.notPaid.net_cents)}) from {year}{" "}
              {d.notPaid.settlements === 1 ? "is" : "are"} not marked paid yet and won&apos;t appear until a payment date is recorded.
            </div>
          )}
          <YtdPayTable rows={d.ytd} />
        </div>
      )}
      {r === "cpa" && (
        <div className="panel">
          <h2>CPA export</h2>
          <p className="muted small mt">Every categorized bank and card transaction for a date range, with category, deductible %, truck, company and the personal flag.</p>
          <form action="/api/reports" className="row mt">
            <input type="hidden" name="type" value="cpa" />{f.entityId && <input type="hidden" name="co" value={f.entityId} />}
            <input type="date" name="from" defaultValue={`${year}-01-01`} /><input type="date" name="to" defaultValue={`${year}-12-31`} />
            <button className="primary">Download CSV</button>
          </form>
        </div>
      )}
      {r === "unmatched" && (
        <div className="panel">
          <h2>Loads with no truck or driver</h2>
          <p className="muted small mt mb-3">Add the name as written to the person&apos;s aliases (Admin → People), or the truck&apos;s unit number.</p>
          <UnmatchedTable rows={d.unmatched} />
        </div>
      )}
    </>
  );
}
