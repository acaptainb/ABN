import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, num, pct, monthLabel, signClass } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { Waterfall, BarList, type Step } from "@/components/charts";
import { LoadCard, OPEN_LOADS_SQL, type Card } from "@/components/LoadCard";
import { MapView } from "./map/MapView";
import { IconTruck, IconUsers, IconRoute, IconAlertTriangle, IconFileAlert, IconCircleCheck } from "@tabler/icons-react";
import { ACTIVE } from "@/lib/dispatch";
import { dateTime, date } from "@/lib/format";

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
    const canOps = has(u, "dispatch.view", "fleet.view");
    const [ops] = await q<{ trucks: number; on_load: number; available: number; shop: number; out: number; no_driver: number;
      drivers: number; drivers_assigned: number; drivers_out: number; done_month: number }>(
      `select (select count(*)::int from truck_status_now) trucks,
              (select count(*)::int from truck_status_now where status = 'on_load') on_load,
              (select count(*)::int from truck_status_now where status = 'available') available,
              (select count(*)::int from truck_status_now where status = 'maintenance') shop,
              (select count(*)::int from truck_status_now where status in ('out_of_service','inactive')) "out",
              (select count(*)::int from truck_status_now where drivers is null) no_driver,
              (select count(*)::int from people where active and role in ('driver','owner')) drivers,
              (select count(distinct a.person_id)::int from truck_assignments a join people p on p.id = a.person_id
                 where p.active and current_date between a.start_date and coalesce(a.end_date,'infinity')) drivers_assigned,
              (select count(*)::int from people where active and status <> 'active') drivers_out,
              (select count(*)::int from loads where dispatch_status = 'completed' and pu_date between $1 and $2) done_month`, [f.month, f.monthEnd]);
    const open = canOps ? await q<Card>(OPEN_LOADS_SQL) : [];
    const mapTrucks = canOps ? await q<{ id: number; unit_no: string; short_name: string; net_cents: number | null; gps_device_id: string | null; lat: number | null; lon: number | null; ts: Date | null; speed_mph: number | null }>(
      `select t.id, t.unit_no, e.short_name, null::bigint net_cents, t.gps_device_id, lp.lat, lp.lon, lp.ts, lp.speed_mph
         from trucks t join entities e on e.id = t.entity_id left join truck_last_position lp on lp.truck_id = t.id where t.active order by t.unit_no`) : [];
    const expiring = await q<{ kind: string; ref_id: number; label: string; item: string; expires_on: string; expired: boolean }>(
      "select kind, ref_id, label, item, expires_on, expires_on < current_date expired from expirations where expires_on <= current_date + 30 order by expires_on limit 8");
    const activity = canOps ? await q<{ ts: Date; load_id: number; load_number: string | null; kind: string; to_status: string | null; body: string | null; name: string | null }>(
      `select e.ts, e.load_id, coalesce(l.load_number, l.trip_id) load_number, e.kind, e.to_status, e.body, us.name
         from load_events e join loads l on l.id = e.load_id left join users us on us.id = e.user_id order by e.ts desc limit 8`) : [];
    const [ar] = has(u, "finance.view") ? await q<{ owed: number; overdue: number }>(
      "select coalesce(sum(balance_cents) filter (where status = 'sent'),0)::bigint owed, coalesce(sum(balance_cents) filter (where status = 'sent' and days_overdue > 0),0)::bigint overdue from invoice_balances") : [{ owed: 0, overdue: 0 }];
    return { ar, entities, p, unowned: unowned.c, target, prev: prev?.net ?? null, alerts, alertSum, trucks, recovery, byCompany, money: has(u, "finance.view"),
             canOps, ops, open, mapTrucks, expiring, activity };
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
      {d.canOps && (
        <>
          <section className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", marginBottom: 14 }}>
            <Link href="/trucks" className="stat-chip" style={{ color: "var(--text)" }}><span className="ico"><IconTruck size={17} /></span><div><b>{d.ops.trucks}</b><div className="small muted">trucks · {d.ops.on_load} on a load</div></div></Link>
            <Link href="/dispatch" className="stat-chip" style={{ color: "var(--text)" }}><span className="ico" style={{ background: "var(--profit-soft)", color: "var(--profit)" }}><IconCircleCheck size={17} /></span><div><b>{d.ops.available}</b><div className="small muted">available · {d.ops.shop} in shop · {d.ops.out} out</div></div></Link>
            <Link href="/people" className="stat-chip" style={{ color: "var(--text)" }}><span className="ico"><IconUsers size={17} /></span><div><b>{d.ops.drivers_assigned}/{d.ops.drivers}</b><div className="small muted">drivers assigned{d.ops.drivers_out ? ` · ${d.ops.drivers_out} off` : ""}</div></div></Link>
            <Link href="/dispatch" className="stat-chip" style={{ color: "var(--text)" }}><span className="ico" style={{ background: "var(--cyan-soft)" }}><IconRoute size={17} /></span><div><b>{d.open.filter((c) => ACTIVE.includes(c.dispatch_status)).length}</b><div className="small muted">active loads · {d.ops.done_month} done this month</div></div></Link>
            <Link href="/documents?view=expiring" className="stat-chip" style={{ color: "var(--text)" }}><span className="ico" style={{ background: "var(--loss-soft)", color: "var(--loss)" }}><IconFileAlert size={17} /></span><div><b>{d.expiring.length}</b><div className="small muted">expiring in 30 days</div></div></Link>
            <Link href="/alerts" className="stat-chip" style={{ color: "var(--text)" }}><span className="ico" style={{ background: "var(--loss-soft)", color: "var(--loss)" }}><IconAlertTriangle size={17} /></span><div><b>{d.alertSum.n}</b><div className="small muted">open alerts</div></div></Link>
          </section>

          <section className="grid ops3" style={{ marginBottom: 14 }}>
            <div className="panel" style={{ maxHeight: 460, overflowY: "auto" }}>
              <div className="panel-head"><h2>Active loads</h2><Link className="small" href="/dispatch">Dispatch →</Link></div>
              {d.open.length === 0 ? <p className="muted small">No open loads.</p> : (
                <div className="stack" style={{ gap: 10 }}>{d.open.slice(0, 12).map((c) => <LoadCard key={c.id} c={c} compact={!ACTIVE.includes(c.dispatch_status)} />)}</div>
              )}
            </div>
            <MapView height={460} trucks={d.mapTrucks.map((t) => ({ ...t, ts: t.ts ? t.ts.toISOString() : null }))} fills={[]}
              gpsConnected={d.mapTrucks.some((t) => t.lat != null)} gpsConfigured={Boolean(process.env.GPS_INGEST_TOKEN)} />
            <div className="stack">
              <div className="panel">
                <div className="panel-head"><h2>Expiring soon</h2><Link className="small" href="/documents?view=expiring">All →</Link></div>
                {d.expiring.length === 0 ? <p className="muted small">Nothing expires in the next 30 days.</p> : (
                  <table><tbody>{d.expiring.map((x, i) => (
                    <tr key={i}><td><Link href={x.kind === "truck" ? `/trucks/${x.ref_id}?tab=profile` : x.kind === "person" ? `/people/${x.ref_id}` : `/api/documents/${x.ref_id}`}>{x.label}</Link> <span className="faint small">{x.item}</span></td>
                      <td className={`num small ${x.expired ? "neg" : ""}`}>{x.expired ? "expired " : ""}{date(x.expires_on)}</td></tr>))}</tbody></table>
                )}
              </div>
              <div className="panel">
                <h2>Recent activity</h2>
                {d.activity.length === 0 ? <p className="muted small mt">No dispatch activity yet.</p> : (
                  <div className="stack mt" style={{ gap: 8 }}>{d.activity.map((a, i) => (
                    <Link key={i} href={`/dispatch/loads/${a.load_id}`} className="small" style={{ color: "var(--text)" }}>
                      <span className="muted">{dateTime(a.ts)}</span> · <b>#{a.load_number}</b> {a.kind === "status" ? `→ ${(a.to_status ?? "").replace("_", " ")}` : a.body}
                    </Link>))}</div>
                )}
              </div>
            </div>
          </section>
        </>
      )}

      {!d.money ? null : <>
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
        <Link href="/finance/invoices" className="kpi" style={{ color: "var(--text)" }}>
          <div className="label">Owed to you</div>
          <div className="value">{money(Number(d.ar.owed))}</div>
          <div className="sub">{Number(d.ar.overdue) ? <span className="neg">{money(Number(d.ar.overdue))} overdue</span> : "nothing overdue"}</div>
        </Link>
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
      </>}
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
