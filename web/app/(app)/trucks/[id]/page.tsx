import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { readFilters, href } from "@/lib/filters";
import { money, moneyExact, num, date, dateTime, monthLabel, signClass } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { entitiesQ } from "@/lib/queries";
import { DocsPanel } from "@/components/DocsPanel";
import { DotFileCard } from "@/components/DotFileCard";
import { Timeline } from "@/components/Timeline";
import { TruckStatus } from "@/components/TruckStatus";
import {
  ageText,
  isStopFault,
  positionSourceLabel,
  sortFaultsByUrgency,
  sortSchedulesByUrgency,
  type ExternalMaintRow,
  type TruckFaultRow,
  type TruckInspectionRow,
} from "@/lib/samsara";

export default async function TruckPage(props: PageProps<"/trucks/[id]">) {
  const { id } = await props.params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const tab = typeof sp.tab === "string" ? sp.tab : "profile";
  const d = await db(async (q, u) => {
    const [t] = await q<Record<string, unknown> & { id: number; unit_no: string; short_name: string; ownership: string; tank_capacity_gal: number; eld_device_id: string | null; gps_device_id: string | null; toll_transponder: string | null; make: string | null; model: string | null; year: number | null;
      vin: string | null; plate: string | null; plate_state: string | null; registration_expires: string | null; insurance_expires: string | null; inspection_expires: string | null; insurance_policy: string | null;
      odometer: number | null; odometer_at: string | null; live_status: string | null; active_load_id: number | null; load_number: string | null; drivers: string | null }>(
      `select t.id, t.unit_no, t.ownership, t.tank_capacity_gal::float8, t.eld_device_id, t.gps_device_id, t.toll_transponder, t.make, t.model, t.year,
              t.vin, t.plate, t.plate_state, t.registration_expires, t.insurance_expires, t.inspection_expires, t.insurance_policy,
              t.odometer::float8, t.odometer_at::text, e.short_name, s.status live_status, s.active_load_id, s.load_number, s.drivers
         from trucks t join entities e on e.id = t.entity_id left join truck_status_now s on s.truck_id = t.id where t.id = $1`, [id]);
    if (!t) return null;
    return {
      u, t,
      entities: await entitiesQ(q),
      months: await q<Record<string, number> & { month: string }>(
        `select g.mm::date::text as month, p.gross_cents, p.owner_pay_cents, p.driver_pay_cents, p.fuel_cents, p.truck_payment_cents,
                p.insurance_cents, p.repairs_cents, p.trailer_cents, p.other_cents, p.recovered_cents, p.truck_net_cents,
                p.overhead_share_cents, p.miles::float8, p.mpg::float8
           from generate_series(($2::date - interval '5 months'), $2::date, interval '1 month') g(mm)
           left join truck_month_pnl_alloc p on p.truck_id = $1 and p.month = g.mm::date order by g.mm desc`, [id, f.month]),
      assignments: await q<{ id: number; full_name: string; person_id: number; seat: string; tier: string; start_date: string; end_date: string | null }>(
        `select a.id, p.full_name, p.id person_id, a.seat,
                case t.basis when 'percent' then t.label || ' ' || t.percent || '%'
                             when 'per_load' then t.label || ' $' || round(t.rate_cents / 100.0, 2) || '/load'
                             else t.label || ' ' || round(t.rate_cents, 2) || '¢/mi' end tier,
                a.start_date, a.end_date
           from truck_assignments a join people p on p.id = a.person_id join pay_tiers t on t.id = a.pay_tier_id
          where a.truck_id = $1 order by a.start_date desc`, [id]),
      loads: await q<{ id: number; trip_id: string; load_id: string; pu_date: string; origin_city: string; origin_state: string; dest_city: string; dest_state: string; loaded_miles: number; revenue_cents: number; status: string; rate_verified: boolean; load_count_in_trip: number | null; dispatched_name: string | null }>(
        `select id, trip_id, load_id, pu_date, origin_city, origin_state, dest_city, dest_state, loaded_miles::float8, revenue_cents, status, rate_verified, load_count_in_trip, dispatched_name
           from loads where truck_id = $1 and pu_date between $2 and $3 order by pu_date`, [id, f.month, f.monthEnd]),
      fuel: await q<{ id: number; ts: Date; merchant: string; city: string; state: string; product: string; gallons: number; amount_cents: number; card_last4: string; flagged: boolean }>(
        `select f.id, f.ts, f.merchant, f.city, f.state, f.product, f.gallons::float8, f.amount_cents, f.card_last4,
                exists (select 1 from alerts a where a.evidence->'fuel_tx_ids' @> to_jsonb(f.id)) flagged
           from fuel_tx f where f.truck_id = $1 and f.ts >= $2::date and f.ts < ($3::date + 1) order by f.ts`, [id, f.month, f.monthEnd]),
      costs: await q<{ id: number; type: string; amount_cents: number; target_cap_cents: number | null; taken_cents: number; frequency: string; charge_to: string; start_date: string; end_date: string | null }>(
        `select rc.id, rc.type, rc.amount_cents, rc.target_cap_cents, coalesce(t.taken_cents, 0)::bigint taken_cents,
                rc.frequency, rc.charge_to, rc.start_date, rc.end_date
           from recurring_costs rc left join recurring_cost_taken t on t.recurring_cost_id = rc.id
          where rc.truck_id = $1 order by coalesce(rc.end_date,'infinity') desc`, [id]),
      cards: await q<{ id: number; provider: string; last4: string; status: string; start_date: string; end_date: string | null }>(
        "select id, provider, last4, status, start_date, end_date from fuel_cards where truck_id = $1 order by status, start_date desc", [id]),
      alerts: has(u, "alerts.view") ? await q<{ id: number; rule_code: string; severity: string; title: string; status: string; amount_cents: number | null; created_at: Date }>(
        "select id, rule_code, severity, title, status, amount_cents, created_at from alerts where truck_id = $1 order by created_at desc limit 50", [id]) : [],
      eld: await q<{ state: string; miles: number }>(
        "select state, sum(miles)::float8 miles from eld_miles where truck_id = $1 and period_start between $2 and $3 group by state order by 2 desc", [id, f.month, f.monthEnd]),
      faults: await q<TruckFaultRow>(
        `select id, truck_id, code, description, lamps, severity, occurrences, first_seen_at, last_seen_at, cleared_at
           from truck_faults
          where truck_id = $1 and cleared_at is null
          order by case when severity = 'stop' or 'stop' = any(lamps) then 0 when severity = 'warning' then 1 else 2 end, last_seen_at desc
          limit 20`,
        [id],
      ),
      lastInspection: (
        await q<TruckInspectionRow>(
          `select id, truck_id, trailer_name, person_id, driver_name, kind, done_at, result, odometer::float8
             from truck_inspections
            where truck_id = $1
            order by done_at desc
            limit 1`,
          [id],
        )
      )[0] ?? null,
      openDefects: (
        await q<{ n: number }>(
          "select count(*)::int n from inspection_defects where truck_id = $1 and resolved_at is null",
          [id],
        )
      )[0]?.n ?? 0,
      abnNextService: (
        await q<{ plan_id: number; title: string; miles_left: number | null; days_left: number | null; status: string; next_due_on: string | null }>(
          `select plan_id, title, miles_left::float8, days_left, status, next_due_on::text
             from maintenance_due
            where truck_id = $1
            order by case status when 'overdue' then 0 when 'due_soon' then 1 when 'unknown' then 2 else 3 end,
                     least(coalesce(days_left, 99999), coalesce(miles_left / 100, 99999))
            limit 1`,
          [id],
        )
      )[0] ?? null,
      samsaraSchedules: await q<ExternalMaintRow>(
        `select id, what, external_id, truck_id, title, status, due_on::text, due_miles::float8, due_hours::float8,
                opened_on::text, closed_on::text, odometer::float8, cost_cents, shop, notes, copied_to, updated_at
           from external_maintenance
          where truck_id = $1 and what = 'schedule'`,
        [id],
      ),
      lastPos: (
        await q<{ source: string; ts: Date }>(
          `select source, ts
             from gps_positions
            where truck_id = $1
            order by (source <> 'phone' and ts >= now() - make_interval(mins => app.setting_num(org_id, 'gps_silent_minutes', 30)::int)) desc, ts desc
            limit 1`,
          [id],
        )
      )[0] ?? null,
    };
  }, "fleet.view", "dispatch.view");
  if (!d) notFound();
  const { t } = d;
  const cur = d.months[0];
  const faultsSorted = sortFaultsByUrgency(d.faults);
  const samsaraNextService =
    sortSchedulesByUrgency(
      d.samsaraSchedules.map((s) => ({ ...s, truck_odometer: t.odometer })),
    )[0] ?? null;
  const tabs = [["profile", "Profile"], ["timeline", "Timeline"], ["pnl", "Monthly P&L"], ["loads", `Loads (${d.loads.length})`], ["fuel", `Fuel (${d.fuel.length})`], ["miles", "Miles"], ["setup", "Setup"], ["dot", "DOT file"], ["docs", "Documents"], ["alerts", `Alerts (${d.alerts.filter((a) => a.status === "open").length})`]];
  const loadedMiles = d.loads.reduce((s, l) => s + Number(l.loaded_miles ?? 0), 0);
  const eldMiles = d.eld.reduce((s, e) => s + Number(e.miles), 0);
  const rows: [string, string][] = [["gross_cents", "Gross revenue"], ["owner_pay_cents", "Owner pay"], ["driver_pay_cents", "Driver pay"], ["fuel_cents", "Fuel"], ["truck_payment_cents", "Truck payment"], ["insurance_cents", "Insurance"], ["repairs_cents", "Repairs"], ["trailer_cents", "Trailer"], ["other_cents", "Tolls, ELD, other"], ["recovered_cents", "Owner deductions recovered"], ["truck_net_cents", "Truck net"], ["overhead_share_cents", "Overhead share"]];

  return (
    <>
      <PageHeader title={`Truck ${t.unit_no}`} entities={d.entities} showFilters>
        {has(d.u, "fleet.edit") && <Link className="btn" href={`/admin/trucks/${t.id}`}>Edit</Link>}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}>
        {t.short_name} · {t.ownership === "owner_op" ? "Owner-operator" : "Company truck"} · {[t.year, t.make, t.model].filter(Boolean).join(" ") || "no make/model"} · tank {t.tank_capacity_gal} gal
        {" · "}{monthLabel(f.month)}: <span className={signClass(cur?.truck_net_cents)}>{money((cur?.truck_net_cents ?? 0) - (cur?.overhead_share_cents ?? 0), { sign: true })} net</span>
      </p>
      <nav className="tabs">{tabs.map(([k, l]) => <Link key={k} href={href(`/trucks/${t.id}`, sp, { tab: k })} className={tab === k ? "on" : ""}>{l}</Link>)}</nav>

      {tab === "profile" && (
        <div className="grid g2">
          <div className="panel">
            <div className="panel-head"><h2>Truck</h2><TruckStatus s={t.live_status} load={t.load_number} loadId={t.active_load_id} /></div>
            <dl className="kv">
              <dt>Unit</dt><dd>{t.unit_no}</dd><dt>Company</dt><dd>{t.short_name}</dd>
              <dt>Type</dt><dd>{t.ownership === "owner_op" ? "Owner-operator" : "Company truck"}</dd>
              <dt>Make / model</dt><dd>{[t.year, t.make, t.model].filter(Boolean).join(" ") || "—"}</dd>
              <dt>VIN</dt><dd className="mono">{t.vin ?? "—"}</dd><dt>Plate</dt><dd>{t.plate ? `${t.plate} ${t.plate_state ?? ""}` : "—"}</dd>
              <dt>Driver(s) now</dt><dd>{t.drivers ?? <span className="neg">nobody assigned</span>}</dd>
              <dt>Odometer</dt><dd>{t.odometer ? `${num(t.odometer)} mi` : "—"}{t.odometer_at ? <span className="faint"> on {date(t.odometer_at)}</span> : null}</dd>
              <dt>Last position</dt><dd>{d.lastPos ? <>{positionSourceLabel(d.lastPos.source)} <span className="faint">· {ageText(d.lastPos.ts)}</span></> : "—"}</dd>
              <dt>Tank</dt><dd>{t.tank_capacity_gal} gal</dd>
              <dt>Toll transponder</dt><dd className="mono">{t.toll_transponder ?? "—"}</dd>
            </dl>
          </div>
          <div className="panel">
            <h2>Compliance</h2>
            <table className="mt"><tbody>
              {([["Registration", t.registration_expires], ["Insurance", t.insurance_expires], ["Annual inspection", t.inspection_expires]] as [string, string | null][]).map(([k, v]) => (
                <tr key={k}><td className="muted">{k}</td><td className="num">{v ? <Expiry d={v} /> : <span className="faint">not set</span>}</td></tr>
              ))}
              <tr><td className="muted">Insurance policy</td><td className="num">{t.insurance_policy ?? "—"}</td></tr>
            </tbody></table>
            {has(d.u, "fleet.edit") && <p className="small mt"><Link href={`/admin/trucks/${t.id}`}>Update dates →</Link></p>}
          </div>
          <div className="panel" style={{ gridColumn: "1 / -1" }}>
            <div className="panel-head">
              <h2>Faults, inspection &amp; next service</h2>
              {has(d.u, "maintenance.view", "fleet.view") && (
                <Link className="small" href={`/maintenance?truck=${t.id}`}>Open in Maintenance →</Link>
              )}
            </div>
            <div className="grid g3">
              <div>
                <h3 style={{ marginBottom: 6 }}>Current faults</h3>
                {faultsSorted.length === 0 ? (
                  <p className="small muted">No open faults.</p>
                ) : (
                  <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0, gap: 6 }}>
                    {faultsSorted.slice(0, 5).map((fl) => {
                      const stop = isStopFault(fl);
                      return (
                        <li key={fl.id} className="small">
                          <span className={`badge ${stop ? "high" : fl.severity === "warning" ? "med" : "info"}`}>
                            {stop ? "Stop lamp" : fl.severity === "warning" ? "Warning" : "Info"}
                          </span>{" "}
                          <span className="mono">{fl.code}</span>
                          {fl.description ? <span className="muted"> — {fl.description}</span> : null}
                          <span className="faint"> · {ageText(fl.last_seen_at)}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
              <div>
                <h3 style={{ marginBottom: 6 }}>Last inspection</h3>
                {d.lastInspection ? (
                  <div className="small">
                    <span className={`badge ${d.lastInspection.result === "unsafe" ? "high" : d.lastInspection.result === "resolved" ? "med" : "ok"}`}>
                      {d.lastInspection.result === "unsafe" ? "Unsafe" : d.lastInspection.result === "resolved" ? "Resolved" : "Safe"}
                    </span>{" "}
                    <span>{d.lastInspection.kind.replace("_", "-")}</span>
                    <div className="muted" style={{ marginTop: 4 }}>
                      {d.lastInspection.driver_name ? `${d.lastInspection.driver_name} · ` : ""}
                      {ageText(d.lastInspection.done_at)} ({dateTime(d.lastInspection.done_at)})
                    </div>
                    {d.openDefects > 0 && (
                      <div className="neg" style={{ marginTop: 4 }}>
                        {d.openDefects} open defect{d.openDefects === 1 ? "" : "s"}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="small muted">No inspections recorded.</p>
                )}
              </div>
              <div>
                <h3 style={{ marginBottom: 6 }}>Next service</h3>
                {d.abnNextService || samsaraNextService ? (
                  <div className="stack" style={{ gap: 6 }}>
                    {d.abnNextService && (
                      <div className="small">
                        <span className={`badge ${d.abnNextService.status === "overdue" ? "high" : d.abnNextService.status === "due_soon" ? "med" : "ok"}`}>
                          {d.abnNextService.status === "overdue" ? "Overdue" : d.abnNextService.status === "due_soon" ? "Due soon" : "ABN"}
                        </span>{" "}
                        <b>{d.abnNextService.title}</b>
                        <div className="muted mono" style={{ marginTop: 2 }}>
                          {[d.abnNextService.miles_left != null && `${num(Math.round(d.abnNextService.miles_left))} mi`, d.abnNextService.days_left != null && `${d.abnNextService.days_left}d`].filter(Boolean).join(" · ") || "—"}
                        </div>
                      </div>
                    )}
                    {samsaraNextService && (
                      <div className="small">
                        <span className={`badge ${samsaraNextService.due.status === "overdue" ? "high" : samsaraNextService.due.status === "due_soon" ? "med" : "ok"}`}>
                          {samsaraNextService.due.status === "overdue" ? "Overdue" : samsaraNextService.due.status === "due_soon" ? "Due soon" : "Samsara"}
                        </span>{" "}
                        <b>{samsaraNextService.title}</b>
                        <div className="muted mono" style={{ marginTop: 2 }}>
                          {samsaraNextService.due.summary}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="small muted">No scheduled service.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "timeline" && <Timeline subject="truck" id={t.id} path={`/trucks/${t.id}`} sp={sp} />}
      {tab === "dot" && <DotFileCard subject="truck" id={t.id} />}
      {tab === "docs" && <DocsPanel link={{ truck_id: t.id }} category="truck" title="Truck documents" hint="Registration, insurance, inspections, repairs, permits" />}

      {tab === "pnl" && (
        <div className="panel table-wrap">
          <table>
            <thead><tr><th /> {d.months.map((m) => <th key={m.month} className="num">{monthLabel(m.month).replace(/ \d{4}$/, "")}</th>)}</tr></thead>
            <tbody>
              {rows.map(([k, label]) => (
                <tr key={k}>
                  <td className={k === "truck_net_cents" ? "" : "muted"}>{k === "truck_net_cents" ? <b>{label}</b> : label}</td>
                  {d.months.map((m) => <td key={m.month} className={`num ${k === "truck_net_cents" ? signClass(m[k]) : ""}`}>{m[k] ? money(m[k]) : <span className="faint">—</span>}</td>)}
                </tr>
              ))}
              <tr><td><b>Net after overhead</b></td>{d.months.map((m) => { const v = (m.truck_net_cents ?? 0) - (m.overhead_share_cents ?? 0); return <td key={m.month} className={`num ${signClass(v)}`}><b>{money(v, { sign: true })}</b></td>; })}</tr>
              <tr><td className="muted">Miles</td>{d.months.map((m) => <td key={m.month} className="num">{num(m.miles)}</td>)}</tr>
              <tr><td className="muted">MPG</td>{d.months.map((m) => <td key={m.month} className="num">{m.mpg ?? "—"}</td>)}</tr>
            </tbody>
          </table>
        </div>
      )}

      {tab === "loads" && (
        <div className="panel table-wrap">
          {d.loads.length === 0 ? <div className="empty"><b>No loads this month</b>Import the Relay trips CSV on the <Link href="/imports">Imports</Link> page.</div> : (
            <table>
              <thead><tr><th>Pickup</th><th>Trip / load</th><th>Route</th><th>Driver (as dispatched)</th><th className="num">Miles</th><th className="num">Revenue</th><th>Flags</th></tr></thead>
              <tbody>{d.loads.map((l) => (
                <tr key={l.id}>
                  <td>{date(l.pu_date)}</td><td className="mono">{l.trip_id}{l.load_id ? ` / ${l.load_id}` : ""}</td>
                  <td>{l.origin_city}, {l.origin_state} → {l.dest_city}, {l.dest_state}</td>
                  <td className="muted">{l.dispatched_name ?? "—"}</td>
                  <td className="num">{num(l.loaded_miles)}</td><td className="num">{moneyExact(l.revenue_cents)}</td>
                  <td>
                    {l.status === "tonu" && <span className="badge med">TONU</span>}
                    {l.status === "canceled_paid" && <span className="badge med">canceled — paid</span>}
                    {l.status === "canceled_unpaid" && <span className="badge">canceled — excluded</span>}
                    {(l.load_count_in_trip ?? 1) > 1 && !l.rate_verified && <span className="badge high">multi-load, rate unverified</span>}
                  </td>
                </tr>))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "fuel" && (
        <div className="panel table-wrap">
          {d.fuel.length === 0 ? <div className="empty"><b>No fuel this month</b>Import TCS or Mudflap exports; fills match this truck through its fuel cards.</div> : (
            <table>
              <thead><tr><th>When</th><th>Where</th><th>Card</th><th>Product</th><th className="num">Gallons</th><th className="num">Amount</th><th /></tr></thead>
              <tbody>{d.fuel.map((x) => (
                <tr key={x.id}>
                  <td>{dateTime(x.ts)}</td><td>{x.merchant} <span className="muted">{x.city}, {x.state}</span></td><td className="mono">{x.card_last4}</td>
                  <td>{x.product}</td><td className="num">{num(x.gallons, 1)}</td><td className="num">{moneyExact(x.amount_cents)}</td>
                  <td>{x.flagged && <span className="badge high">flagged</span>}{Number(x.gallons) > t.tank_capacity_gal * 1.05 && <span className="badge high">over tank</span>}</td>
                </tr>))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "miles" && (
        <div className="grid g2">
          <div className="panel">
            <h2>ELD vs. loaded miles</h2>
            <dl className="kv mt">
              <dt>ELD miles</dt><dd>{eldMiles ? num(eldMiles) : <span className="muted">no ELD import for this month</span>}</dd>
              <dt>Loaded miles</dt><dd>{num(loadedMiles)}</dd>
              <dt>Unloaded</dt><dd className={eldMiles && eldMiles - loadedMiles > eldMiles * 0.2 ? "neg" : ""}>{eldMiles ? num(eldMiles - loadedMiles) : "—"}</dd>
            </dl>
          </div>
          <div className="panel">
            <h2>ELD miles by state</h2>
            {d.eld.length === 0 ? <p className="muted">No ELD data yet.</p> : <table><tbody>{d.eld.map((e) => <tr key={e.state}><td>{e.state}</td><td className="num">{num(e.miles)}</td></tr>)}</tbody></table>}
          </div>
        </div>
      )}

      {tab === "setup" && (
        <div className="grid g2">
          <div className="panel">
            <div className="panel-head"><h2>Assignments</h2>{has(d.u, "fleet.edit") && <Link className="small" href={`/admin/assignments/new?truck_id=${t.id}`}>+ Assign person</Link>}</div>
            {d.assignments.length === 0 ? <p className="muted">Nobody assigned yet.</p> : (
              <table><tbody>{d.assignments.map((a) => (
                <tr key={a.id}><td><Link href={`/people/${a.person_id}`}>{a.full_name}</Link></td><td className="muted">{a.seat}</td><td className="muted small">{a.tier}</td>
                  <td className="small">{date(a.start_date)} → {a.end_date ? date(a.end_date) : <span className="pos">now</span>}</td>
                  <td>{has(d.u, "fleet.edit") && <Link className="small" href={`/admin/assignments/${a.id}`}>edit</Link>}</td></tr>))}</tbody></table>
            )}
          </div>
          <div className="panel">
            <div className="panel-head"><h2>Recurring costs</h2>{has(d.u, "fleet.edit") && <Link className="small" href={`/admin/recurring-costs/new?truck_id=${t.id}`}>+ Add cost</Link>}</div>
            {d.costs.length === 0 ? <p className="muted">None yet: truck payment, insurance, IFTA/ELD, trailer rent.</p> : (
              <table><tbody>{d.costs.map((c) => (
                <tr key={c.id} style={c.end_date ? { opacity: 0.55 } : undefined}>
                  <td>{c.type.replace("_", " ")}</td>
                  <td className="num">{moneyExact(c.amount_cents)}</td>
                  <td className="muted small">
                    {c.frequency.replace("_", " ")} · {c.charge_to === "owner" ? "deduct from owner" : "company pays"}
                    {c.target_cap_cents != null && (
                      <div className="font-mono text-[11px] text-emerald-400">
                        escrow {moneyExact(c.taken_cents)} / {moneyExact(c.target_cap_cents)} cap
                      </div>
                    )}
                  </td>
                  <td className="small">{date(c.start_date)}{c.end_date ? ` → ${date(c.end_date)}` : ""}</td>
                  <td><Link className="small" href={`/admin/recurring-costs/${c.id}`}>edit</Link></td>
                </tr>))}</tbody></table>
            )}
          </div>
          <div className="panel">
            <div className="panel-head"><h2>Fuel cards</h2>{has(d.u, "fleet.edit") && <Link className="small" href={`/admin/fuel-cards/new?truck_id=${t.id}`}>+ Add card</Link>}</div>
            {d.cards.length === 0 ? <p className="muted">No cards linked.</p> : (
              <table><tbody>{d.cards.map((c) => <tr key={c.id}><td>{c.provider} ····{c.last4}</td><td><span className={`badge ${c.status === "active" ? "ok" : c.status === "lost" ? "high" : ""}`}>{c.status}</span></td><td className="small">{date(c.start_date)}{c.end_date ? ` → ${date(c.end_date)}` : ""}</td></tr>)}</tbody></table>
            )}
          </div>
          <div className="panel">
            <h2>Devices</h2>
            <dl className="kv mt">
              <dt>ELD device</dt><dd className="mono">{t.eld_device_id ?? <span className="neg">not set</span>}</dd>
              <dt>GPS device</dt><dd className="mono">{t.gps_device_id ?? <span className="muted">not connected</span>}</dd>
              <dt>Toll transponder</dt><dd className="mono">{t.toll_transponder ?? <span className="muted">not set</span>}</dd>
            </dl>
          </div>
        </div>
      )}

      {tab === "alerts" && (
        <div className="panel table-wrap">
          {d.alerts.length === 0 ? <p className="muted">No alerts for this truck.</p> : (
            <table><tbody>{d.alerts.map((a) => (
              <tr key={a.id}><td><span className={`badge ${a.severity}`}>{a.rule_code}</span></td><td><Link href={`/alerts/${a.id}`}>{a.title}</Link></td>
                <td className="num">{a.amount_cents ? money(Math.abs(a.amount_cents)) : ""}</td><td><span className={`badge ${a.status === "open" ? "warn" : "ok"}`}>{a.status}</span></td><td className="muted small">{date(a.created_at.toISOString())}</td></tr>))}</tbody></table>
          )}
        </div>
      )}
    </>
  );
}

function Expiry({ d }: { d: string }) {
  return <span>{date(d)}</span>;
}
