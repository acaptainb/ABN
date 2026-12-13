import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import {
  BridgeTable,
  BrokerScorecardTable,
  IftaEntityTable,
  IftaTable,
  PnlTable,
  ProfitReportTable,
  UnmatchedTable,
  YtdPayTable,
  type BridgeRow,
  type BrokerScoreRow,
  type IftaEntityRow,
  type IftaRow,
  type PnlReportRow,
  type ProfitReportRow,
  type UnmatchedLoadRow,
  type YtdPayRow,
} from "./ReportsTables";

export const metadata = { title: "Reports" };

export default async function Reports(props: PageProps<"/reports">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const r = typeof sp.r === "string" ? sp.r : "pnl";
  const year = f.month.slice(0, 4);
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    pnl: await q<PnlReportRow>(
      `select e.short_name, p.month::text, p.gross_cents, p.net_cents, p.overhead_cents from entity_month_pnl p join entities e on e.id = p.entity_id
        where extract(year from p.month) = $1 and ${entityCond("p.entity_id", 2)} order by p.month desc, e.id`, [Number(year), f.entityId]),
    cash: await q<{ short_name: string; booked_cents: number; cash_cents: number; uncollected_cents: number }>(
      `select e.short_name, c.booked_cents, c.cash_cents, c.uncollected_cents from cash_vs_booked c join entities e on e.id = c.entity_id
        where c.month = $1 and ${entityCond("c.entity_id", 2)}`, [f.month, f.entityId]),
    bridge: r === "bridge" ? await q<BridgeRow>(
      `select e.short_name, b.month::text, b.booked_cents, b.in_transit_start_cents, b.in_transit_end_cents, b.in_transit_end_loads,
              b.delivered_cents, b.cash_cents, b.receivable_change_cents
         from month_in_transit_bridge b join entities e on e.id = b.entity_id
        where extract(year from b.month) = $1 and ${entityCond("b.entity_id", 2)}
        order by b.month desc, e.id`, [Number(year), f.entityId]) : [],
    brokers: r === "brokers" ? await q<BrokerScoreRow>(
      `select customer_id, name, mc, payment_terms_days, fmcsa_status, loads, revenue_cents, invoices, invoices_paid,
              avg_days_to_pay::float8, avg_days_late::float8, paid_on_time_pct::float8, open_cents, overdue_cents,
              short_pay_loads, short_pay_cents
         from broker_scorecard order by revenue_cents desc`) : [],
    ytd: has(u, "settlements.view") ? await q<YtdPayRow>(
      `select p.full_name, p.role, sum(s.net_cents)::bigint net_cents, count(*)::int n from settlements s join people p on p.id = s.person_id
        where s.status in ('approved','paid') and extract(year from s.period_end) = $1 and ${entityCond("s.entity_id", 2)}
        group by 1, 2 order by 1`, [Number(year), f.entityId]) : [],
    profit: ["loads", "drivers", "customers", "lanes"].includes(r) ? await q<ProfitReportRow>(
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
    ifta: r === "ifta" ? await q<IftaRow>(
      "select state, miles::float8, gallons::float8 from ifta_by_state where quarter = date_trunc('quarter', $1::date)::date order by state", [f.month]) : [],
    iftaEntity: r === "ifta" ? await q<IftaEntityRow>(
      `select entity, usdot, state, miles::float8, gallons::float8 from ifta_by_entity
        where quarter = date_trunc('quarter', $1::date)::date and ${entityCond("entity_id", 2)}
        order by entity nulls last, state`, [f.month, f.entityId]) : [],
    unmatched: await q<UnmatchedLoadRow>(
      `select l.id, l.trip_id, l.pu_date::text, l.dispatched_name, l.revenue_cents, t.unit_no from q_unmatched_loads l left join trucks t on t.id = l.truck_id order by l.pu_date desc limit 200`),
  }), "reports.view");
  const tabs: [string, string][] = [
    ["pnl", "Monthly P&L"], ["bridge", "In-Transit Bridge"], ["brokers", "Broker Scorecard"],
    ["loads", "Profit by load"], ["drivers", "By driver"], ["customers", "By customer"], ["lanes", "By lane"],
    ["ifta", "IFTA"], ["qb", "QuickBooks"], ["cash", "Cash vs. booked"], ["ytd", "YTD pay (1099)"],
    ["cpa", "CPA export"], ["unmatched", `Unmatched loads (${d.unmatched.length})`],
  ];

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
      {r === "bridge" && (
        <div className="panel">
          <div className="panel-head"><h2>Month-End In-Transit Bridge, {year}</h2><span className="muted small">Booked + Transit Start − Transit End = Delivered − Cash = AR Change</span></div>
          <BridgeTable rows={d.bridge} />
        </div>
      )}
      {r === "brokers" && (
        <div className="panel">
          <div className="panel-head"><h2>Broker Payment Scorecard (last 365 days)</h2><span className="muted small">FMCSA authority · avg days to pay · short-pay leakage</span></div>
          <BrokerScorecardTable rows={d.brokers} />
        </div>
      )}
      {["loads", "drivers", "customers", "lanes"].includes(r) && (
        <div className="panel">
          <div className="panel-head"><h2>{tabs.find((t) => t[0] === r)?.[1]} · {monthLabel(f.month)}</h2><span className="muted small">sortable · pay by pay terms · fuel shared by miles</span></div>
          <ProfitReportTable rows={d.profit} kind={r as "loads" | "drivers" | "customers" | "lanes"} />
        </div>
      )}
      {r === "ifta" && (
        <div className="stack">
          <div className="panel">
            <div className="panel-head"><h2>IFTA by Company / USDOT — quarter of {monthLabel(f.month)}</h2><a className="btn small" href={`/api/reports?type=ifta&q=${f.month}`}>Download CSV</a></div>
            <p className="muted small mb-3">
              Filed per LLC / USDOT using tractor diesel gallons only (excluding reefer &amp; DEF).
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
          <div className="panel-head"><h2>Year-to-date pay, {year}</h2><span className="muted small">approved and paid settlements · for 1099s</span></div>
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
