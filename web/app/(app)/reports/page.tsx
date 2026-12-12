import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, moneyExact, date, monthLabel, signClass } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Reports" };

export default async function Reports(props: PageProps<"/reports">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const r = typeof sp.r === "string" ? sp.r : "pnl";
  const year = f.month.slice(0, 4);
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    pnl: await q<{ short_name: string; month: string; gross_cents: number; net_cents: number; overhead_cents: number }>(
      `select e.short_name, p.month::text, p.gross_cents, p.net_cents, p.overhead_cents from entity_month_pnl p join entities e on e.id = p.entity_id
        where extract(year from p.month) = $1 and ${entityCond("p.entity_id", 2)} order by p.month desc, e.id`, [Number(year), f.entityId]),
    cash: await q<{ short_name: string; booked_cents: number; cash_cents: number; uncollected_cents: number }>(
      `select e.short_name, c.booked_cents, c.cash_cents, c.uncollected_cents from cash_vs_booked c join entities e on e.id = c.entity_id
        where c.month = $1 and ${entityCond("c.entity_id", 2)}`, [f.month, f.entityId]),
    ytd: has(u, "settlements.view") ? await q<{ full_name: string; role: string; net_cents: number; n: number }>(
      `select p.full_name, p.role, sum(s.net_cents)::bigint net_cents, count(*)::int n from settlements s join people p on p.id = s.person_id
        where s.status in ('approved','paid') and extract(year from s.period_end) = $1 and ${entityCond("s.entity_id", 2)}
        group by 1, 2 order by 1`, [Number(year), f.entityId]) : [],
    profit: ["loads", "drivers", "customers", "lanes"].includes(r) ? await q<{ key: string; label: string; href: string | null; n: number; revenue: number; pay: number; expenses: number; fuel: number; miles: number | null; est: number }>(
      r === "loads" ? `select lp.load_id::text key, lp.load_number || ' · ' || coalesce(lp.origin_city,'') || ' → ' || coalesce(lp.dest_city,'') label, '/dispatch/loads/' || lp.load_id href,
                              1 n, lp.revenue_cents revenue, lp.pay_cents pay, lp.expense_cents expenses, lp.fuel_share_cents fuel, lp.loaded_miles miles,
                              (lp.revenue_status = 'estimated')::int est
                         from load_profit lp where lp.month = $1 and ${entityCond("lp.entity_id", 2)} order by (lp.revenue_cents - lp.pay_cents - lp.expense_cents - lp.fuel_share_cents) limit 300`
      : `select ${r === "drivers" ? "coalesce(p.full_name, 'No driver')" : r === "customers" ? "coalesce(c.name, 'No customer')" : "coalesce(lp.origin_state,'?') || ' → ' || coalesce(lp.dest_state,'?')"} label,
                ${r === "drivers" ? "lp.person_id::text" : r === "customers" ? "lp.customer_id::text" : "coalesce(lp.origin_state,'?') || coalesce(lp.dest_state,'?')"} key,
                ${r === "drivers" ? "case when lp.person_id is null then null else '/people/' || lp.person_id end" : "null"} href,
                count(*)::int n, sum(lp.revenue_cents)::bigint revenue, sum(lp.pay_cents)::bigint pay, sum(lp.expense_cents)::bigint expenses,
                sum(lp.fuel_share_cents)::bigint fuel, sum(lp.loaded_miles) miles, sum((lp.revenue_status = 'estimated')::int)::int est
           from load_profit lp left join people p on p.id = lp.person_id left join customers c on c.id = lp.customer_id
          where lp.month = $1 and ${entityCond("lp.entity_id", 2)} group by 1, 2, 3
          order by sum(lp.revenue_cents - lp.pay_cents - lp.expense_cents - lp.fuel_share_cents) limit 300`, [f.month, f.entityId]) : [],
    ifta: r === "ifta" ? await q<{ state: string; miles: number; gallons: number }>(
      "select state, miles, gallons from ifta_by_state where quarter = date_trunc('quarter', $1::date)::date order by state", [f.month]) : [],
    unmatched: await q<{ id: number; trip_id: string; pu_date: string; dispatched_name: string | null; revenue_cents: number; unit_no: string | null }>(
      `select l.id, l.trip_id, l.pu_date, l.dispatched_name, l.revenue_cents, t.unit_no from q_unmatched_loads l left join trucks t on t.id = l.truck_id order by l.pu_date desc limit 200`),
  }), "reports.view");
  const tabs: [string, string][] = [["pnl", "Monthly P&L"], ["loads", "Profit by load"], ["drivers", "By driver"], ["customers", "By customer"], ["lanes", "By lane"], ["ifta", "IFTA"], ["qb", "QuickBooks"], ["cash", "Cash vs. booked"], ["ytd", "YTD pay (1099)"], ["cpa", "CPA export"], ["unmatched", `Unmatched loads (${d.unmatched.length})`]];
  return (
    <>
      <PageHeader title="Reports" entities={d.entities} />
      <nav className="tabs">{tabs.map(([k, l]) => <Link key={k} href={href("/reports", sp, { r: k })} className={r === k ? "on" : ""}>{l}</Link>)}</nav>
      {r === "pnl" && (
        <div className="panel">
          <div className="panel-head"><h2>P&amp;L by company, {year}</h2><a className="btn small" href={`/api/reports?type=pnl&year=${year}${f.entityId ? `&co=${f.entityId}` : ""}`}>Download CSV</a></div>
          {d.pnl.length === 0 ? <p className="muted">No data for {year} yet.</p> : (
            <table><thead><tr><th>Month</th><th>Company</th><th className="num">Gross</th><th className="num">Overhead</th><th className="num">Net</th></tr></thead>
              <tbody>{d.pnl.map((p, i) => <tr key={i}><td>{monthLabel(p.month)}</td><td>{p.short_name}</td><td className="num">{money(p.gross_cents)}</td><td className="num">{money(p.overhead_cents)}</td><td className={`num ${signClass(p.net_cents)}`}>{money(p.net_cents, { sign: true })}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
      {["loads", "drivers", "customers", "lanes"].includes(r) && (
        <div className="panel">
          <div className="panel-head"><h2>{tabs.find((t) => t[0] === r)?.[1]} · {monthLabel(f.month)}</h2><span className="muted small">least profitable first · pay by pay terms · fuel shared by miles</span></div>
          {d.profit.length === 0 ? <p className="muted">No loads this month.</p> : (
            <div className="table-wrap"><table>
              <thead><tr><th>{r === "loads" ? "Load" : r === "drivers" ? "Driver" : r === "customers" ? "Customer" : "Lane"}</th>{r !== "loads" && <th className="num">Loads</th>}<th className="num">Revenue</th><th className="num">Pay</th><th className="num">Expenses</th><th className="num">Fuel share</th><th className="num">Profit</th><th className="num">Margin</th><th className="num">Rev / mi</th></tr></thead>
              <tbody>{d.profit.map((x) => {
                const profit = Number(x.revenue) - Number(x.pay) - Number(x.expenses) - Number(x.fuel);
                return (
                  <tr key={x.key}>
                    <td>{x.href ? <Link href={x.href}>{x.label}</Link> : x.label}{x.est > 0 && <span className="badge info" style={{ marginLeft: 6 }}>{r === "loads" ? "estimated" : `${x.est} est.`}</span>}</td>
                    {r !== "loads" && <td className="num">{x.n}</td>}
                    <td className="num">{money(Number(x.revenue))}</td><td className="num">{money(Number(x.pay))}</td><td className="num">{money(Number(x.expenses))}</td><td className="num">{money(Number(x.fuel))}</td>
                    <td className={`num ${signClass(profit)}`}><b>{money(profit, { sign: true })}</b></td>
                    <td className="num">{Number(x.revenue) ? `${((100 * profit) / Number(x.revenue)).toFixed(1)}%` : "—"}</td>
                    <td className="num">{x.miles ? money(Number(x.revenue) / Number(x.miles)) : "—"}</td>
                  </tr>);
              })}</tbody>
            </table></div>
          )}
        </div>
      )}
      {r === "ifta" && (
        <div className="panel">
          <div className="panel-head"><h2>IFTA — quarter of {monthLabel(f.month)}</h2><a className="btn small" href={`/api/reports?type=ifta&q=${f.month}`}>Download CSV</a></div>
          <p className="muted small">Miles by state from ELD imports, diesel gallons bought by state from fuel cards. Give this to whoever files IFTA — ABN doesn&apos;t calculate tax.</p>
          {d.ifta.length === 0 ? <p className="muted">No ELD miles or fuel for this quarter yet.</p> : (() => {
            const miles = d.ifta.reduce((a, x) => a + Number(x.miles), 0), gal = d.ifta.reduce((a, x) => a + Number(x.gallons), 0);
            const mpg = gal ? miles / gal : null;
            return (
              <table className="mt">
                <thead><tr><th>State</th><th className="num">Miles</th><th className="num">Gallons bought</th><th className="num">Gallons used (miles ÷ fleet MPG)</th><th className="num">Net gallons</th></tr></thead>
                <tbody>{d.ifta.map((x) => {
                  const used = mpg ? Number(x.miles) / mpg : 0;
                  return <tr key={x.state}><td>{x.state}</td><td className="num">{Math.round(Number(x.miles)).toLocaleString()}</td><td className="num">{Number(x.gallons).toFixed(1)}</td><td className="num">{used.toFixed(1)}</td><td className={`num ${used - Number(x.gallons) > 0 ? "neg" : "pos"}`}>{(used - Number(x.gallons)).toFixed(1)}</td></tr>;
                })}
                  <tr><td><b>Total</b></td><td className="num"><b>{Math.round(miles).toLocaleString()}</b></td><td className="num"><b>{gal.toFixed(1)}</b></td><td className="num">fleet MPG {mpg ? mpg.toFixed(2) : "—"}</td><td /></tr>
                </tbody>
              </table>
            );
          })()}
        </div>
      )}
      {r === "qb" && (
        <div className="panel">
          <h2>QuickBooks export</h2>
          <p className="muted">CSV files QuickBooks Online can import. Bank/card transactions use the 3-column bank format (Date, Description, Amount) per account; invoices and customer payments come as lists your accountant can import or key in.</p>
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
          <p className="muted small">Booked = loads picked up this month. Cash = deposits categorized as Revenue. A big gap means money still owed — or missing.</p>
          {d.cash.length === 0 ? <p className="muted">No data.</p> : (
            <table className="mt"><thead><tr><th>Company</th><th className="num">Booked</th><th className="num">Cash in</th><th className="num">Not yet received</th></tr></thead>
              <tbody>{d.cash.map((c) => <tr key={c.short_name}><td>{c.short_name}</td><td className="num">{money(c.booked_cents)}</td><td className="num">{money(c.cash_cents)}</td><td className={`num ${c.uncollected_cents > 0 ? "neg" : ""}`}>{money(c.uncollected_cents)}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
      {r === "ytd" && (
        <div className="panel">
          <div className="panel-head"><h2>Year-to-date pay, {year}</h2><span className="muted small">approved and paid settlements · for 1099s</span></div>
          {d.ytd.length === 0 ? <p className="muted">No approved settlements in {year}.</p> : (
            <table><thead><tr><th>Name</th><th>Role</th><th className="num">Settlements</th><th className="num">Net paid</th></tr></thead>
              <tbody>{d.ytd.map((y) => <tr key={y.full_name}><td>{y.full_name}</td><td className="muted">{y.role}</td><td className="num">{y.n}</td><td className="num">{moneyExact(y.net_cents)}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
      {r === "cpa" && (
        <div className="panel">
          <h2>CPA export</h2>
          <p className="muted">Every categorized bank and card transaction for a date range, with category, deductible %, truck, company and the personal flag. Opens in Excel.</p>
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
          <p className="muted small">Add the name as written to the person&apos;s aliases (Admin → People), or the truck&apos;s unit number, then re-import or press “Match again” on the Fuel page.</p>
          {d.unmatched.length === 0 ? <p className="muted">Everything is matched.</p> : (
            <table className="mt"><thead><tr><th>Pickup</th><th>Trip</th><th>Dispatched as</th><th>Truck</th><th className="num">Revenue</th></tr></thead>
              <tbody>{d.unmatched.map((l) => <tr key={l.id}><td>{date(l.pu_date)}</td><td className="mono">{l.trip_id}</td><td>{l.dispatched_name ?? <span className="faint">—</span>}</td><td>{l.unit_no ?? <span className="neg">?</span>}</td><td className="num">{moneyExact(l.revenue_cents)}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
    </>
  );
}
