import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, num, pct, monthLabel, signClass } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { Waterfall, BarList, type Step } from "@/components/charts";

export const metadata = { title: "Overview" };

type Pnl = {
  gross_cents: number; owner_pay_cents: number; driver_pay_cents: number; fuel_cents: number;
  truck_payment_cents: number; insurance_cents: number; repairs_cents: number; trailer_cents: number;
  other_cents: number; recovered_cents: number; overhead_cents: number; net_cents: number; miles: number | null;
};
type TruckRow = {
  id: number; unit_no: string; short_name: string; ownership: string; setup: string | null;
  miles: number | null; gross_cents: number | null; truck_net_cents: number | null; overhead_share_cents: number | null;
  mpg: number | null; loaded_pct: number | null; company_costs_cents: number | null; open_alerts: number;
  owner_pay_cents: number | null; driver_pay_cents: number | null; fuel_cents: number | null;
  truck_payment_cents: number | null; insurance_cents: number | null; repairs_cents: number | null;
  trailer_cents: number | null; other_cents: number | null; recovered_cents: number | null;
};

export default async function Overview(props: PageProps<"/">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const selected = typeof sp.truck === "string" ? Number(sp.truck) : null;

  const d = await db(async (q, u) => {
    const entities = await entitiesQ(q);
    const [p] = await q<Pnl>(
      `select coalesce(sum(gross_cents),0) gross_cents, coalesce(sum(owner_pay_cents),0) owner_pay_cents,
              coalesce(sum(driver_pay_cents),0) driver_pay_cents, coalesce(sum(fuel_cents),0) fuel_cents,
              coalesce(sum(truck_payment_cents),0) truck_payment_cents, coalesce(sum(insurance_cents),0) insurance_cents,
              coalesce(sum(repairs_cents),0) repairs_cents, coalesce(sum(trailer_cents),0) trailer_cents,
              coalesce(sum(other_cents),0) other_cents, coalesce(sum(recovered_cents),0) recovered_cents,
              coalesce(sum(overhead_cents),0) overhead_cents, coalesce(sum(net_cents),0) net_cents, sum(miles) miles
         from entity_month_pnl where month = $1 and ${entityCond("entity_id", 2)}`,
      [f.month, f.entityId],
    );
    // Overhead with no company attached only counts in the all-companies view
    const [unowned] = f.entityId
      ? [{ c: 0 }]
      : await q<{ c: number }>("select coalesce(sum(overhead_cents),0) c from month_overhead where month = $1 and entity_id is null", [f.month]);
    const [target] = await q<{ target_net_cents: number; basis: string | null }>(
      `select target_net_cents, basis from profit_targets where month = $1 and entity_id is not distinct from $2`,
      [f.month, f.entityId],
    );
    const [prev] = await q<{ net: number | null }>(
      `select sum(net_cents) net from entity_month_pnl where month = ($1::date - interval '1 month')::date and ${entityCond("entity_id", 2)}`,
      [f.month, f.entityId],
    );
    const alerts = !has(u, "alerts.view") ? [] : await q<{ id: number; rule_code: string; severity: string; title: string; amount_cents: number | null; unit_no: string | null }>(
      `select a.id, a.rule_code, a.severity, a.title, a.amount_cents, t.unit_no from alerts a left join trucks t on t.id = a.truck_id
        where a.status = 'open' and ${entityCond("a.entity_id", 1)}
        order by case a.severity when 'high' then 0 when 'med' then 1 else 2 end, abs(coalesce(a.amount_cents,0)) desc limit 6`,
      [f.entityId],
    );
    const [alertSum] = !has(u, "alerts.view") ? [{ n: 0, c: 0 }] : await q<{ n: number; c: number }>(
      `select count(*)::int n, coalesce(sum(abs(amount_cents)),0) c from alerts where status = 'open' and ${entityCond("entity_id", 1)}`,
      [f.entityId],
    );
    const trucks = await q<TruckRow>(
      `select t.id, t.unit_no, e.short_name, t.ownership,
              (select string_agg(distinct a.seat, ',') from truck_assignments a where a.truck_id = t.id
                 and $2::date between a.start_date and coalesce(a.end_date, 'infinity')) setup,
              p.miles, p.gross_cents, p.truck_net_cents, p.overhead_share_cents, p.mpg, p.loaded_pct, p.company_costs_cents,
              p.owner_pay_cents, p.driver_pay_cents, p.fuel_cents, p.truck_payment_cents, p.insurance_cents, p.repairs_cents,
              p.trailer_cents, p.other_cents, p.recovered_cents,
              (select count(*)::int from alerts al where al.truck_id = t.id and al.status = 'open') open_alerts
         from trucks t join entities e on e.id = t.entity_id
         left join truck_month_pnl_alloc p on p.truck_id = t.id and p.month = $1
        where (t.active or p.truck_id is not null) and ${entityCond("t.entity_id", 3)}
        order by coalesce(p.truck_net_cents, 0) - coalesce(p.overhead_share_cents, 0), t.unit_no`,
      [f.month, f.monthEnd, f.entityId],
    );
    const recovery = await q<{ unit_no: string; paid_chargeable_cents: number; expected_recurring_cents: number; recovered_cents: number; short_cents: number; recovery_pct: number | null }>(
      `select unit_no, paid_chargeable_cents, expected_recurring_cents, recovered_cents, short_cents, recovery_pct
         from owner_recovery where month = $1 and ${entityCond("entity_id", 2)} order by short_cents desc`,
      [f.month, f.entityId],
    );
    const byCompany = await q<{ short_name: string; gross_cents: number; net_cents: number }>(
      `select e.short_name, coalesce(p.gross_cents,0) gross_cents, coalesce(p.net_cents,0) net_cents
         from entities e left join entity_month_pnl p on p.entity_id = e.id and p.month = $1 where e.active order by e.id`,
      [f.month],
    );
    return { entities, p, unowned: unowned.c, target, prev: prev?.net ?? null, alerts, alertSum, trucks, recovery, byCompany, money: has(u, "finance.view") };
  }, "dashboard.view");

  const p = d.p;
  const net = p.net_cents - d.unowned;
  const overhead = p.overhead_cents + d.unowned;
  const margin = p.gross_cents ? (100 * net) / p.gross_cents : null;
  const perMile = p.miles ? net / p.miles : null;
  const gap = d.target ? net - d.target.target_net_cents : null;
  const steps: Step[] = [
    { label: "Gross revenue", value: p.gross_cents, kind: "total" },
    { label: "Owner pay", value: p.owner_pay_cents, kind: "minus" },
    { label: "Driver pay", value: p.driver_pay_cents, kind: "minus" },
    { label: "Fuel", value: p.fuel_cents, kind: "minus" },
    { label: "Truck payments", value: p.truck_payment_cents, kind: "minus" },
    { label: "Insurance", value: p.insurance_cents, kind: "minus" },
    { label: "Repairs", value: p.repairs_cents, kind: "minus" },
    { label: "Trailer & other", value: p.trailer_cents + p.other_cents, kind: "minus" },
    { label: "Owner deductions", value: p.recovered_cents, kind: "plus" },
    { label: "Overhead", value: overhead, kind: "minus" },
    { label: "Net profit", value: net, kind: "total" },
  ].filter((s, i, all) => s.kind === "total" || s.value !== 0 || all.every((x) => x.value === 0)) as Step[];
  const sel = d.trucks.find((t) => t.id === selected) ?? null;
  const fleetMpg = (() => {
    const xs = d.trucks.filter((t) => t.mpg);
    return xs.length ? xs.reduce((s, t) => s + (t.mpg ?? 0), 0) / xs.length : null;
  })();
  const recoveryTotals = d.recovery.reduce(
    (a, r) => ({ owed: a.owed + Math.max(r.paid_chargeable_cents, r.recovered_cents + r.short_cents), got: a.got + r.recovered_cents, short: a.short + Math.max(0, r.short_cents) }),
    { owed: 0, got: 0, short: 0 },
  );

  return (
    <>
      <PageHeader title={`Overview · ${monthLabel(f.month)}`} entities={d.entities} />

      {sp.denied && <div className="error" style={{ marginBottom: 14 }}>Your role can&apos;t open that page.</div>}
      {!d.money && <div className="notice" style={{ marginBottom: 14 }}>Money figures are hidden or partial for your role. Ask the owner for finance access if you need them.</div>}

      <section className="grid kpis">
        <div className="kpi">
          <div className="label">Gross revenue</div>
          <div className="value">{money(p.gross_cents)}</div>
          <div className="sub">{num(p.miles)} mi</div>
        </div>
        <div className="kpi">
          <div className="label">Net profit</div>
          <div className={`value ${signClass(net)}`}>{money(net)}</div>
          <div className="sub">{pct(margin)} margin{d.prev != null && <> · <span className={signClass(net - d.prev)}>{money(net - d.prev, { sign: true, compact: true })}</span> vs last month</>}</div>
        </div>
        <div className="kpi">
          <div className="label">Gap vs. expected</div>
          <div className={`value ${signClass(gap)}`}>{gap == null ? "—" : money(gap, { sign: true })}</div>
          <div className="sub">{d.target ? `target ${money(d.target.target_net_cents)}` : <Link href={href("/admin/targets/new", sp)}>Set a target</Link>}</div>
        </div>
        <div className="kpi">
          <div className="label">Profit per mile</div>
          <div className={`value ${signClass(perMile)}`}>{perMile == null ? "—" : money(perMile)}</div>
          <div className="sub">net ÷ ELD miles</div>
        </div>
        <div className="kpi">
          <div className="label">Open alerts</div>
          <div className="value">{d.alertSum.n}</div>
          <div className="sub">{money(d.alertSum.c)} at stake</div>
        </div>
      </section>

      <section className="grid g-wide mt">
        <div className="panel">
          <div className="panel-head"><h2>Gross → net</h2><span className="muted small">dashed outline = expected net</span></div>
          <Waterfall steps={steps} expected={d.target?.target_net_cents ?? null} />
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Profit by company</h2><Link className="small" href={href("/map", sp)}>Open map →</Link></div>
          {d.byCompany.length === 0 ? (
            <div className="empty"><b>No companies yet</b><Link href="/admin/companies/new">Add a company</Link></div>
          ) : (
            <BarList
              rows={d.byCompany.map((c) => ({
                label: c.short_name,
                value: c.net_cents,
                color: c.net_cents < 0 ? "var(--loss)" : "var(--profit)",
                note: <span className="faint small">of {money(c.gross_cents, { compact: true })}</span>,
              }))}
              format={(v) => money(v, { sign: true })}
            />
          )}
        </div>
      </section>

      <section className="grid g-wide mt">
        <div className="panel">
          <div className="panel-head"><h2>Profit by truck</h2><span className="muted small">least profitable first · net after overhead share</span></div>
          {d.trucks.length === 0 ? (
            <div className="empty"><b>No trucks yet</b>Add trucks in <Link href="/admin/trucks/new">Admin → Trucks</Link>, then import Relay loads.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr>
                  <th>Unit</th><th>Co.</th><th>Setup</th><th className="num">Miles</th><th className="num">Revenue</th>
                  <th className="num">Profit</th><th className="num">$/mi</th><th className="num">MPG</th><th className="num">Alerts</th>
                </tr></thead>
                <tbody>
                  {d.trucks.map((t) => {
                    const profit = t.truck_net_cents == null ? null : t.truck_net_cents - (t.overhead_share_cents ?? 0);
                    return (
                      <tr key={t.id} className={t.id === selected ? "selected" : ""}>
                        <td><Link href={href("/", sp, { truck: t.id })} scroll={false}>{t.unit_no}</Link></td>
                        <td className="muted">{t.short_name}</td>
                        <td className="muted small">{t.ownership === "owner_op" ? "Owner" : "Company"} · {t.setup?.includes("team") ? "team" : t.setup ? "solo" : <span className="neg">no driver</span>}</td>
                        <td className="num">{num(t.miles)}</td>
                        <td className="num">{money(t.gross_cents ?? 0)}</td>
                        <td className={`num ${signClass(profit)}`}>{profit == null ? "$0" : money(profit, { sign: true })}</td>
                        <td className="num">{profit != null && t.miles ? money(profit / t.miles) : "—"}</td>
                        <td className="num">{t.mpg ?? "—"}</td>
                        <td className="num">{t.open_alerts ? <span className="badge high">{t.open_alerts}</span> : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="stack">
          <div className="panel">
            {sel ? <SelectedTruck t={sel} fleetMpg={fleetMpg} sp={sp} /> : (
              <><h2>Selected truck</h2><p className="muted">Click a unit in the table to see its full P&amp;L here.</p></>
            )}
          </div>

          {d.alerts.length > 0 || d.alertSum.n === 0 ? (
            <div className="panel">
              <div className="panel-head"><h2>Alerts to review</h2><Link className="small" href={href("/alerts", sp)}>All alerts →</Link></div>
              {d.alerts.length === 0 ? <p className="muted">No open alerts.</p> : (
                <div className="stack" style={{ gap: 8 }}>
                  {d.alerts.map((a) => (
                    <Link key={a.id} href={`/alerts/${a.id}`} className="row" style={{ color: "var(--text)" }}>
                      <span className={`badge ${a.severity}`}>{a.rule_code}</span>
                      <span style={{ flex: 1 }}>{a.unit_no && <b>{a.unit_no} · </b>}{a.title}</span>
                      <span className="num">{a.amount_cents ? money(Math.abs(a.amount_cents)) : ""}</span>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          <div className="panel">
            <div className="panel-head">
              <h2>Owner costs recovered</h2>
              <span className="muted small">{recoveryTotals.owed ? pct((100 * recoveryTotals.got) / recoveryTotals.owed) : "—"} · {money(recoveryTotals.short)} short</span>
            </div>
            {d.recovery.length === 0 ? <p className="muted">No owner-operator trucks with activity this month.</p> : (
              <BarList
                max={100}
                format={(v) => pct(v, 0)}
                rows={d.recovery.map((r) => ({
                  label: <>{r.unit_no} <span className="faint small">{money(r.recovered_cents)} of {money(r.recovered_cents + Math.max(0, r.short_cents))}</span></>,
                  value: r.recovery_pct ?? 0,
                  color: (r.recovery_pct ?? 0) < 95 ? "var(--loss)" : "var(--profit)",
                }))}
              />
            )}
          </div>
        </div>
      </section>
    </>
  );
}

function SelectedTruck({ t, fleetMpg, sp }: { t: TruckRow; fleetMpg: number | null; sp: Record<string, string | string[] | undefined> }) {
  const rev = t.gross_cents ?? 0;
  const profit = (t.truck_net_cents ?? 0) - (t.overhead_share_cents ?? 0);
  const lines: [string, number | null, number][] = [
    ["Gross revenue", t.gross_cents, 1],
    ["Owner pay", t.owner_pay_cents, -1],
    ["Driver pay", t.driver_pay_cents, -1],
    ["Fuel", t.fuel_cents, -1],
    ["Truck payment", t.truck_payment_cents, -1],
    ["Insurance", t.insurance_cents, -1],
    ["Repairs", t.repairs_cents, -1],
    ["Trailer", t.trailer_cents, -1],
    ["Tolls, ELD, other", t.other_cents, -1],
    ["Owner deductions recovered", t.recovered_cents, 1],
    ["Overhead share", t.overhead_share_cents, -1],
  ];
  const costPerMile = t.miles ? ((t.company_costs_cents ?? 0) + (t.owner_pay_cents ?? 0) + (t.driver_pay_cents ?? 0)) / t.miles : null;
  const summary =
    rev === 0 ? `Truck ${t.unit_no} has no revenue this month.`
    : profit < 0 ? `Truck ${t.unit_no} lost ${money(-profit)} this month${t.mpg && fleetMpg && t.mpg < fleetMpg * 0.9 ? `, and its MPG is well under the fleet average` : ""}.`
    : `Truck ${t.unit_no} made ${money(profit)} on ${money(rev)} of revenue (${pct((100 * profit) / rev)} margin).`;
  return (
    <>
      <div className="panel-head"><h2>Truck {t.unit_no}</h2><Link className="small" href={href(`/trucks/${t.id}`, sp)}>Details →</Link></div>
      <p style={{ marginTop: 0 }}>{summary}</p>
      <table>
        <tbody>
          {lines.filter(([, v], i) => i === 0 || (v ?? 0) !== 0).map(([label, v, s]) => (
            <tr key={label}><td className="muted">{label}</td><td className={`num ${s < 0 ? "neg" : ""}`}>{s < 0 ? "−" : ""}{money(v ?? 0)}</td></tr>
          ))}
          <tr><td><b>Net</b></td><td className={`num ${signClass(profit)}`}><b>{money(profit, { sign: true })}</b></td></tr>
        </tbody>
      </table>
      <dl className="kv mt small">
        <dt>Revenue / mi</dt><dd className="num" style={{ textAlign: "left" }}>{t.miles ? money(rev / t.miles) : "—"}</dd>
        <dt>Cost / mi</dt><dd>{costPerMile == null ? "—" : money(costPerMile)}</dd>
        <dt>MPG</dt><dd>{t.mpg ?? "—"} {fleetMpg ? <span className="faint">(fleet {fleetMpg.toFixed(2)})</span> : null}</dd>
        <dt>Loaded miles</dt><dd>{pct(t.loaded_pct)}</dd>
      </dl>
    </>
  );
}
