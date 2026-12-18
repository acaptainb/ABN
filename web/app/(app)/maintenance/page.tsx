import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, moneyExact, num } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import {
  ageText,
  buildCopyToAbnDraft,
  isStopFault,
  isWorkOrderOpen,
  sortDefectsByUrgency,
  sortFaultsByUrgency,
  sortInspectionsByUrgency,
  sortSchedulesByUrgency,
  sortWorkOrdersByUrgency,
  type ExternalMaintRow,
  type InspectionDefectRow,
  type TruckFaultRow,
  type TruckInspectionRow,
} from "@/lib/samsara";
import { addPlan, addShop, closeService, openService, stopPlan } from "./actions";
import { CopyToAbnButton } from "./CopyToAbnModal";
import { MaintCostTable, MaintHistoryTable, type MaintCostRow, type MaintHistoryRow } from "./MaintenanceTables";

export const metadata = { title: "Maintenance" };

const KINDS: [string, string][] = [["oil", "Oil change"], ["pm_a", "PM-A service"], ["pm_b", "PM-B service"], ["tires", "Tires"], ["brakes", "Brakes"],
  ["dot_inspection", "DOT annual inspection"], ["reefer", "Reefer service"], ["dpf", "DPF / aftertreatment"], ["alignment", "Alignment"], ["other", "Other"]];
const LABEL = Object.fromEntries([...KINDS, ["repair", "Repair"], ["breakdown", "Breakdown"]]);
const TONE: Record<string, [string, string]> = { overdue: ["high", "Overdue"], due_soon: ["med", "Due soon"], ok: ["ok", "OK"], unknown: ["", "Last service unknown"] };

export default async function Maintenance(props: PageProps<"/maintenance">) {
  const sp = await props.searchParams;
  const truck = Number(sp.truck) || null;
  const d = await db(async (q, u) => {
    const canSeeSamsara = has(u, "maintenance.view");
    const canSettings = has(u, "settings.view", "settings.edit", "settings.manage");
    const [acctCount] = canSettings
      ? await q<{ n: number }>("select count(*)::int n from samsara_accounts")
      : [{ n: 0 }];
    const [samsaraAny] = canSeeSamsara
      ? await q<{ ok: boolean }>(
          `select (
             exists (select 1 from samsara_vehicles)
             or exists (select 1 from truck_faults)
             or exists (select 1 from truck_inspections)
             or exists (select 1 from inspection_defects)
             or exists (select 1 from external_maintenance)
           ) ok`,
        )
      : [{ ok: false }];

    return {
      u,
      canSeeSamsara,
      canSettings,
      samsaraConnected: acctCount.n > 0 || samsaraAny.ok,
      due: await q<{ plan_id: number; truck_id: number; unit_no: string; title: string; every_miles: number | null; every_days: number | null; last_done_on: string | null;
        last_done_miles: number | null; odometer: number | null; miles_left: number | null; next_due_on: string | null; days_left: number | null; status: string }>(
        `select plan_id, truck_id, unit_no, title, every_miles::float8, every_days, last_done_on, last_done_miles::float8,
                odometer::float8, miles_left::float8, next_due_on, days_left, status
           from maintenance_due where ($1::bigint is null or truck_id = $1)
          order by case status when 'overdue' then 0 when 'due_soon' then 1 when 'unknown' then 2 else 3 end, least(coalesce(days_left, 99999), coalesce(miles_left / 100, 99999)), unit_no`, [truck]),
      open: await q<{ id: number; truck_id: number; unit_no: string; title: string; kind: string; opened_on: string; shop: string | null; cost_cents: number; out_of_service: boolean; days: number }>(
        `select r.id, r.truck_id, t.unit_no, r.title, r.kind, r.opened_on::text, s.name shop, r.cost_cents, r.out_of_service, current_date - r.opened_on days
           from service_records r join trucks t on t.id = r.truck_id left join shops s on s.id = r.shop_id
          where r.closed_on is null and ($1::bigint is null or r.truck_id = $1) order by r.opened_on`, [truck]),
      history: await q<MaintHistoryRow>(
        `select r.id, t.unit_no, r.title, r.kind, r.opened_on::text, r.closed_on::text, s.name shop, r.cost_cents, r.odometer::float8
           from service_records r join trucks t on t.id = r.truck_id left join shops s on s.id = r.shop_id
          where r.closed_on is not null and ($1::bigint is null or r.truck_id = $1) order by r.closed_on desc limit 60`, [truck]),
      costs: await q<MaintCostRow>(
        `select t.unit_no, t.id truck_id, coalesce(sum(r.cost_cents), 0)::bigint cost_cents, count(r.id)::int jobs,
                coalesce(sum(case when r.out_of_service then coalesce(r.closed_on, current_date) - r.opened_on end), 0)::int down_days
           from trucks t left join service_records r on r.truck_id = t.id and r.opened_on > current_date - 365
          where t.active group by 1, 2 order by 3 desc`),
      trucks: await q<{ id: number; unit_no: string; odometer: number | null }>("select id, unit_no, odometer::float8 from trucks where active order by unit_no"),
      plans: await q<{ id: number; truck_id: number; label: string }>("select p.id, p.truck_id, t.unit_no || ' · ' || p.title label from maintenance_plans p join trucks t on t.id = p.truck_id where p.active order by 3"),
      shops: await q<{ id: number; name: string }>("select id, name from shops where active order by name"),
      samsaraFaults: canSeeSamsara
        ? await q<TruckFaultRow>(
            `select f.id, f.truck_id, t.unit_no, f.code, f.description, f.lamps, f.severity, f.occurrences,
                    f.first_seen_at, f.last_seen_at, f.cleared_at
               from truck_faults f join trucks t on t.id = f.truck_id
              where f.cleared_at is null and ($1::bigint is null or f.truck_id = $1)
              order by case when f.severity = 'stop' or 'stop' = any(f.lamps) then 0 when f.severity = 'warning' then 1 else 2 end,
                       f.last_seen_at desc
              limit 60`,
            [truck],
          )
        : [],
      samsaraInspections: canSeeSamsara
        ? await q<TruckInspectionRow>(
            `select i.id, i.truck_id, t.unit_no, i.trailer_name, i.person_id, i.driver_name,
                    i.kind, i.done_at, i.result, i.odometer::float8
               from truck_inspections i left join trucks t on t.id = i.truck_id
              where ($1::bigint is null or i.truck_id = $1)
              order by case i.result when 'unsafe' then 0 when 'resolved' then 1 else 2 end, i.done_at desc
              limit 40`,
            [truck],
          )
        : [],
      samsaraDefects: canSeeSamsara
        ? await q<InspectionDefectRow>(
            `select d.id, d.truck_id, t.unit_no, d.trailer_name, d.kind, d.comment, d.reported_at, d.resolved_at
               from inspection_defects d left join trucks t on t.id = d.truck_id
              where d.resolved_at is null and ($1::bigint is null or d.truck_id = $1)
              order by d.reported_at desc
              limit 60`,
            [truck],
          )
        : [],
      samsaraExternal: canSeeSamsara
        ? await q<ExternalMaintRow>(
            `select em.id, em.what, em.external_id, em.truck_id, t.unit_no, t.odometer::float8 as truck_odometer,
                    em.title, em.status, em.due_on::text, em.due_miles::float8, em.due_hours::float8,
                    em.opened_on::text, em.closed_on::text, em.odometer::float8, em.cost_cents, em.shop,
                    em.notes, em.copied_to, em.updated_at
               from external_maintenance em left join trucks t on t.id = em.truck_id
              where ($1::bigint is null or em.truck_id = $1)
              order by em.updated_at desc nulls last, em.id desc
              limit 100`,
            [truck],
          )
        : [],
    };
  }, "maintenance.view", "fleet.view");
  const canEdit = has(d.u, "maintenance.edit", "maintenance.create");
  const canCopySamsara = has(d.u, "maintenance.edit");
  const sel = d.trucks.find((t) => t.id === truck);
  const counts = { overdue: d.due.filter((x) => x.status === "overdue").length, soon: d.due.filter((x) => x.status === "due_soon").length };

  const faultsSorted = sortFaultsByUrgency(d.samsaraFaults);
  const unsafeInspections = sortInspectionsByUrgency(d.samsaraInspections).filter((i) => i.result === "unsafe");
  const openDefects = sortDefectsByUrgency(d.samsaraDefects);
  const schedulesSorted = sortSchedulesByUrgency(d.samsaraExternal.filter((x) => x.what === "schedule"));
  const urgentSchedules = schedulesSorted.filter((x) => x.due.status === "overdue" || x.due.status === "due_soon");
  const otherSchedules = schedulesSorted.filter((x) => x.due.status !== "overdue" && x.due.status !== "due_soon");
  const workOrdersSorted = sortWorkOrdersByUrgency(d.samsaraExternal.filter((x) => x.what === "work_order"));
  const openWorkOrders = workOrdersSorted.filter((x) => isWorkOrderOpen(x));
  const stopFaultCount = faultsSorted.filter((f) => isStopFault(f)).length;
  return (
    <>
      <LiveRefresh topics={["fleet"]} wait={3000} />
      <PageHeader title={sel ? `Maintenance · truck ${sel.unit_no}` : "Maintenance"} showFilters={false}>
        {sel && <Link className="btn" href="/maintenance">All trucks</Link>}
      </PageHeader>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      <div className="row" style={{ marginBottom: 12, gap: 8 }}>
        <span className="badge high font-mono">{counts.overdue} overdue{d.samsaraConnected ? " in ABN" : ""}</span>
        <span className="badge med font-mono">{counts.soon} due soon{d.samsaraConnected ? " in ABN" : ""}</span>
        <span className="badge font-mono">{d.open.length} in shop now</span>
        <span className="spacer" />
        <span className="small muted">Miles come from GPS/ELD odometer when connected, otherwise from service records.</span>
      </div>
      {!d.samsaraConnected && d.canSettings && (
        <p className="small faint" style={{ margin: "0 0 12px" }}>
          Want live engine faults, inspections, and schedules from your trucks? <Link href="/admin/samsara">Connect Samsara</Link>.
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)] gap-3">
        <div className="stack">
          {d.canSeeSamsara && d.samsaraConnected && (
            <div className="panel">
              <div className="panel-head" style={{ flexWrap: "wrap" }}>
                <div>
                  <h2>From the trucks (Samsara)</h2>
                  <p className="small muted" style={{ margin: "2px 0 0" }}>
                    Samsara costs are not in ABN&apos;s profit until you add them to ABN.
                  </p>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {stopFaultCount > 0 && <span className="badge high font-mono">{stopFaultCount} stop fault{stopFaultCount === 1 ? "" : "s"}</span>}
                  {unsafeInspections.length > 0 && <span className="badge high font-mono">{unsafeInspections.length} unsafe</span>}
                  {openDefects.length > 0 && <span className="badge med font-mono">{openDefects.length} open defect{openDefects.length === 1 ? "" : "s"}</span>}
                  {openWorkOrders.length > 0 && <span className="badge font-mono">{openWorkOrders.length} open work order{openWorkOrders.length === 1 ? "" : "s"}</span>}
                </div>
              </div>

              {faultsSorted.length === 0 &&
              unsafeInspections.length === 0 &&
              openDefects.length === 0 &&
              schedulesSorted.length === 0 &&
              workOrdersSorted.length === 0 ? (
                <p className="small muted">
                  {sel ? `Nothing from Samsara for truck ${sel.unit_no} right now.` : "No faults, defects, schedules, or work orders from Samsara yet."}
                </p>
              ) : (
                <div className="stack" style={{ gap: 14 }}>
                  {/* 1. Stop-lamp & engine faults (stop-lamp first) */}
                  {faultsSorted.length > 0 && (
                    <section>
                      <h3 style={{ marginBottom: 6 }}>Engine faults ({faultsSorted.length})</h3>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr><th>Truck</th><th>Severity</th><th>Code &amp; fault</th><th>Seen</th></tr>
                          </thead>
                          <tbody>
                            {faultsSorted.map((f) => {
                              const stop = isStopFault(f);
                              return (
                                <tr key={f.id}>
                                  <td>
                                    <Link href={`/trucks/${f.truck_id}`} className="font-mono font-semibold">
                                      {f.unit_no}
                                    </Link>
                                  </td>
                                  <td>
                                    <span className={`badge ${stop ? "high" : f.severity === "warning" ? "med" : "info"}`}>
                                      {stop ? "Stop lamp" : f.severity === "warning" ? "Warning" : "Info"}
                                    </span>
                                  </td>
                                  <td>
                                    <div className="mono">{f.code}</div>
                                    <div className="small muted">
                                      {f.description || "Engine fault"}
                                      {f.lamps.length > 0 ? ` · lamps: ${f.lamps.join(", ").replace(/_/g, " ")}` : ""}
                                      {f.occurrences && f.occurrences > 1 ? ` · ×${f.occurrences}` : ""}
                                    </div>
                                  </td>
                                  <td className="small muted mono" style={{ whiteSpace: "nowrap" }}>
                                    {ageText(f.last_seen_at)}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  {/* 2. Unsafe inspections & open defects */}
                  {(unsafeInspections.length > 0 || openDefects.length > 0) && (
                    <section>
                      <h3 style={{ marginBottom: 6 }}>
                        Unsafe inspections &amp; open defects ({unsafeInspections.length + openDefects.length})
                      </h3>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr><th>Truck</th><th>Item</th><th>Details</th><th>Age</th></tr>
                          </thead>
                          <tbody>
                            {unsafeInspections.map((ins) => (
                              <tr key={`ins-${ins.id}`}>
                                <td>
                                  {ins.truck_id ? (
                                    <Link href={`/trucks/${ins.truck_id}`} className="font-mono font-semibold">
                                      {ins.unit_no ?? ins.truck_id}
                                    </Link>
                                  ) : (
                                    <span className="small muted">Unmatched</span>
                                  )}
                                </td>
                                <td><span className="badge high">Unsafe inspection</span></td>
                                <td className="small">
                                  {ins.kind.replace("_", "-")}
                                  {ins.driver_name ? ` · ${ins.driver_name}` : ""}
                                  {ins.trailer_name ? ` · trailer ${ins.trailer_name}` : ""}
                                </td>
                                <td className="small muted mono" style={{ whiteSpace: "nowrap" }}>
                                  {ageText(ins.done_at)}
                                </td>
                              </tr>
                            ))}
                            {openDefects.map((def) => (
                              <tr key={`def-${def.id}`}>
                                <td>
                                  {def.truck_id ? (
                                    <Link href={`/trucks/${def.truck_id}`} className="font-mono font-semibold">
                                      {def.unit_no ?? def.truck_id}
                                    </Link>
                                  ) : (
                                    <span className="small muted">Unmatched</span>
                                  )}
                                </td>
                                <td><span className="badge med">Open defect</span></td>
                                <td className="small">
                                  {def.kind ? <b>{def.kind}: </b> : null}
                                  {def.comment || "Driver defect reported"}
                                  {def.trailer_name ? ` · trailer ${def.trailer_name}` : ""}
                                </td>
                                <td className="small muted mono" style={{ whiteSpace: "nowrap" }}>
                                  {ageText(def.reported_at)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  {/* 3. Services overdue or due soon (by miles or date, with how much left) */}
                  {(urgentSchedules.length > 0 || otherSchedules.length > 0) && (
                    <section>
                      <h3 style={{ marginBottom: 6 }}>
                        Samsara service schedules ({urgentSchedules.length} overdue / due soon)
                      </h3>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr><th>Truck</th><th>Service</th><th>Left / overdue</th><th>Status</th><th>Age</th><th /></tr>
                          </thead>
                          <tbody>
                            {schedulesSorted.map((s) => {
                              const draft = canCopySamsara ? buildCopyToAbnDraft(s) : null;
                              const badgeCls =
                                s.due.status === "overdue" ? "high" : s.due.status === "due_soon" ? "med" : s.due.status === "ok" ? "ok" : "";
                              const badgeLabel =
                                s.due.status === "overdue" ? "Overdue" : s.due.status === "due_soon" ? "Due soon" : s.due.status === "ok" ? "OK" : "Unknown";
                              return (
                                <tr key={s.id}>
                                  <td>
                                    {s.truck_id ? (
                                      <Link href={`/trucks/${s.truck_id}`} className="font-mono font-semibold">
                                        {s.unit_no ?? s.truck_id}
                                      </Link>
                                    ) : (
                                      <span className="small muted">Unmatched</span>
                                    )}
                                  </td>
                                  <td>
                                    <div>{s.title}</div>
                                    {s.due_on && <div className="small muted mono">Due {date(s.due_on)}{s.due_miles ? ` · ${num(s.due_miles)} mi` : ""}</div>}
                                  </td>
                                  <td className="small mono">{s.due.summary}</td>
                                  <td><span className={`badge ${badgeCls}`}>{badgeLabel}</span></td>
                                  <td className="small muted mono" style={{ whiteSpace: "nowrap" }}>{ageText(s.updated_at)}</td>
                                  <td>
                                    {s.copied_to != null ? (
                                      <span className="badge ok">Added to ABN</span>
                                    ) : draft ? (
                                      <CopyToAbnButton draft={draft} kinds={KINDS} plans={d.plans} shops={d.shops} truckFilter={truck} />
                                    ) : null}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  {/* 4. Open work orders */}
                  {workOrdersSorted.length > 0 && (
                    <section>
                      <h3 style={{ marginBottom: 6 }}>
                        Samsara work orders ({openWorkOrders.length} open)
                      </h3>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr><th>Truck</th><th>Work order</th><th>Cost (Samsara)</th><th>Age</th><th /></tr>
                          </thead>
                          <tbody>
                            {workOrdersSorted.map((wo) => {
                              const open = isWorkOrderOpen(wo);
                              const draft = canCopySamsara ? buildCopyToAbnDraft(wo) : null;
                              return (
                                <tr key={wo.id}>
                                  <td>
                                    {wo.truck_id ? (
                                      <Link href={`/trucks/${wo.truck_id}`} className="font-mono font-semibold">
                                        {wo.unit_no ?? wo.truck_id}
                                      </Link>
                                    ) : (
                                      <span className="small muted">Unmatched</span>
                                    )}
                                  </td>
                                  <td>
                                    <div>
                                      {wo.title}{" "}
                                      <span className={`badge ${open ? "med" : "ok"}`}>{wo.status ? (wo.status[0].toUpperCase() + wo.status.slice(1)).replace(/_/g, " ") : open ? "Open" : "Closed"}</span>
                                    </div>
                                    <div className="small muted">
                                      {[wo.shop, wo.opened_on ? `opened ${date(wo.opened_on)}` : null, wo.odometer ? `${num(wo.odometer)} mi` : null].filter(Boolean).join(" · ")}
                                    </div>
                                  </td>
                                  <td className="num">
                                    {wo.cost_cents != null && wo.cost_cents > 0 ? moneyExact(wo.cost_cents) : <span className="muted">—</span>}
                                  </td>
                                  <td className="small muted mono" style={{ whiteSpace: "nowrap" }}>
                                    {ageText(wo.updated_at ?? wo.opened_on)}
                                  </td>
                                  <td>
                                    {wo.copied_to != null ? (
                                      <span className="badge ok">Added to ABN</span>
                                    ) : draft ? (
                                      <CopyToAbnButton draft={draft} kinds={KINDS} plans={d.plans} shops={d.shops} truckFilter={truck} />
                                    ) : null}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="panel">
            <div className="panel-head"><h2>Schedules</h2></div>
            {d.due.length === 0 ? (
              <div className="empty"><b>No schedules yet</b>Add oil changes, PM services and inspections on the right — ABN reminds you before they&apos;re due.</div>
            ) : (
              <div className="table-wrap"><table>
                <thead><tr><th>Truck</th><th>Service</th><th>Every</th><th>Last done</th><th>Next due</th><th>Status</th><th /></tr></thead>
                <tbody>{d.due.map((x) => (
                  <tr key={x.plan_id}>
                    <td><Link href={`/maintenance?truck=${x.truck_id}`} className="font-mono font-semibold">{x.unit_no}</Link></td>
                    <td>{x.title}</td>
                    <td className="small mono">{[x.every_miles && `${num(x.every_miles)} mi`, x.every_days && `${x.every_days}d`].filter(Boolean).join(" / ")}</td>
                    <td className="small mono">{x.last_done_on ? date(x.last_done_on) : "—"}{x.last_done_miles ? ` · ${num(x.last_done_miles)} mi` : ""}</td>
                    <td className="small mono">{[x.miles_left != null && `${num(Math.round(x.miles_left))} mi`, x.days_left != null && `${x.days_left}d`].filter(Boolean).join(" · ") || "—"}</td>
                    <td><span className={`badge ${TONE[x.status]?.[0] ?? ""}`}>{TONE[x.status]?.[1] ?? x.status}</span></td>
                    <td>{canEdit && <form action={stopPlan.bind(null, x.plan_id)}><button className="small" title="Stop this schedule">Turn off</button></form>}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </div>

          <div className="panel">
            <div className="panel-head"><h2>In the shop now</h2></div>
            {d.open.length === 0 ? <p className="muted small">No open service jobs.</p> : (
              <div className="table-wrap"><table><tbody>{d.open.map((r) => (
                <tr key={r.id}>
                  <td><b className="font-mono">{r.unit_no}</b></td>
                  <td>{r.title}<div className="small muted">{LABEL[r.kind] ?? r.kind}{r.shop ? ` · ${r.shop}` : ""} · since {date(r.opened_on)} ({r.days}d){r.out_of_service ? " · out of service" : ""}</div></td>
                  <td>{canEdit && (
                    <form action={closeService.bind(null, r.id)} className="row">
                      <input type="date" name="closed_on" aria-label="Finished on" />
                      <input name="cost" placeholder="Final cost $" aria-label="Final cost" style={{ width: 100 }} />
                      <input name="odometer" placeholder="Odometer" aria-label="Odometer" style={{ width: 95 }} />
                      <button className="small primary">Done</button>
                    </form>)}</td>
                </tr>))}</tbody></table></div>
            )}
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Service history</h2></div>
            <MaintHistoryTable rows={d.history} labels={LABEL} />
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Last 12 months by truck</h2></div>
            <MaintCostTable rows={d.costs} />
          </div>
        </div>

        {canEdit && (
          <div className="stack">
            <div className="panel">
              <h2>Record service or repair</h2>
              <form action={openService} className="stack mt">
                <select name="truck_id" required defaultValue={truck ?? ""} aria-label="Truck"><option value="" disabled>Truck…</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}</option>)}</select>
                <input name="title" placeholder="What was done (e.g. Oil change, Brake chamber)" aria-label="Work" required />
                <div className="row">
                  <select name="kind" defaultValue="repair" aria-label="Kind"><option value="repair">Repair</option><option value="breakdown">Breakdown</option>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                  <select name="plan_id" defaultValue="" aria-label="Schedule it completes"><option value="">No schedule</option>{d.plans.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
                </div>
                <div className="row">
                  <input type="date" name="opened_on" aria-label="Date" />
                  <input name="odometer" placeholder="Odometer" aria-label="Odometer" />
                </div>
                <div className="row">
                  <select name="shop_id" defaultValue="" aria-label="Shop"><option value="">Shop…</option>{d.shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                  <input name="cost" placeholder="Cost $" aria-label="Cost" />
                </div>
                <label className="check small"><input type="checkbox" name="out_of_service" defaultChecked /> Truck is in the shop (can&apos;t be dispatched until done)</label>
                <label className="check small"><input type="checkbox" name="done" /> Already finished (record only)</label>
                <input name="notes" placeholder="Notes" aria-label="Notes" />
                <button className="primary">Save</button>
              </form>
            </div>
            <div className="panel">
              <h2>Add a schedule</h2>
              <form action={addPlan} className="stack mt">
                <select name="truck_id" required defaultValue={truck ?? ""} aria-label="Truck"><option value="" disabled>Truck…</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}{t.odometer ? ` (${num(t.odometer)} mi)` : ""}</option>)}</select>
                <div className="row">
                  <select name="kind" defaultValue="oil" aria-label="Kind">{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                  <input name="title" placeholder="Name (e.g. Oil change)" aria-label="Name" />
                </div>
                <div className="row"><input name="every_miles" placeholder="Every … miles" aria-label="Every miles" /><input name="every_days" placeholder="Every … days" aria-label="Every days" /></div>
                <div className="row"><input type="date" name="last_done_on" aria-label="Last done on" /><input name="last_done_miles" placeholder="Last done at … mi" aria-label="Last done miles" /></div>
                <button>Add schedule</button>
              </form>
            </div>
            <div className="panel">
              <h2>Shops</h2>
              <ul className="small muted mt" style={{ paddingLeft: 16 }}>{d.shops.map((s) => <li key={s.id}>{s.name}</li>)}</ul>
              <form action={addShop} className="stack mt">
                <input name="name" placeholder="Shop name" aria-label="Shop name" />
                <div className="row"><input name="phone" placeholder="Phone" aria-label="Phone" /><input name="city" placeholder="City" aria-label="City" /><input name="state" placeholder="ST" aria-label="State" style={{ width: 56 }} /></div>
                <button className="small">Add shop</button>
              </form>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
