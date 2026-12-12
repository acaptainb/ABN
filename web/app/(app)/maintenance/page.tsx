import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, moneyExact, num } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import { addPlan, addShop, closeService, openService, stopPlan } from "./actions";

export const metadata = { title: "Maintenance" };

const KINDS: [string, string][] = [["oil", "Oil change"], ["pm_a", "PM-A service"], ["pm_b", "PM-B service"], ["tires", "Tires"], ["brakes", "Brakes"],
  ["dot_inspection", "DOT annual inspection"], ["reefer", "Reefer service"], ["dpf", "DPF / aftertreatment"], ["alignment", "Alignment"], ["other", "Other"]];
const LABEL = Object.fromEntries([...KINDS, ["repair", "Repair"], ["breakdown", "Breakdown"]]);
const TONE: Record<string, [string, string]> = { overdue: ["high", "Overdue"], due_soon: ["med", "Due soon"], ok: ["ok", "OK"], unknown: ["", "Last service unknown"] };

export default async function Maintenance(props: PageProps<"/maintenance">) {
  const sp = await props.searchParams;
  const truck = Number(sp.truck) || null;
  const d = await db(async (q, u) => ({
    u,
    due: await q<{ plan_id: number; truck_id: number; unit_no: string; title: string; every_miles: number | null; every_days: number | null; last_done_on: string | null;
      last_done_miles: number | null; odometer: number | null; miles_left: number | null; next_due_on: string | null; days_left: number | null; status: string }>(
      `select * from maintenance_due where ($1::bigint is null or truck_id = $1)
        order by case status when 'overdue' then 0 when 'due_soon' then 1 when 'unknown' then 2 else 3 end, least(coalesce(days_left, 99999), coalesce(miles_left / 100, 99999)), unit_no`, [truck]),
    open: await q<{ id: number; truck_id: number; unit_no: string; title: string; kind: string; opened_on: string; shop: string | null; cost_cents: number; out_of_service: boolean; days: number }>(
      `select r.id, r.truck_id, t.unit_no, r.title, r.kind, r.opened_on, s.name shop, r.cost_cents, r.out_of_service, current_date - r.opened_on days
         from service_records r join trucks t on t.id = r.truck_id left join shops s on s.id = r.shop_id
        where r.closed_on is null and ($1::bigint is null or r.truck_id = $1) order by r.opened_on`, [truck]),
    history: await q<{ id: number; unit_no: string; title: string; kind: string; opened_on: string; closed_on: string | null; shop: string | null; cost_cents: number; odometer: number | null }>(
      `select r.id, t.unit_no, r.title, r.kind, r.opened_on, r.closed_on, s.name shop, r.cost_cents, r.odometer
         from service_records r join trucks t on t.id = r.truck_id left join shops s on s.id = r.shop_id
        where r.closed_on is not null and ($1::bigint is null or r.truck_id = $1) order by r.closed_on desc limit 60`, [truck]),
    costs: await q<{ unit_no: string; truck_id: number; cost_cents: number; jobs: number; down_days: number }>(
      `select t.unit_no, t.id truck_id, coalesce(sum(r.cost_cents), 0)::bigint cost_cents, count(r.id)::int jobs,
              coalesce(sum(case when r.out_of_service then coalesce(r.closed_on, current_date) - r.opened_on end), 0)::int down_days
         from trucks t left join service_records r on r.truck_id = t.id and r.opened_on > current_date - 365
        where t.active group by 1, 2 order by 3 desc`),
    trucks: await q<{ id: number; unit_no: string; odometer: number | null }>("select id, unit_no, odometer from trucks where active order by unit_no"),
    plans: await q<{ id: number; label: string }>("select p.id, t.unit_no || ' · ' || p.title label from maintenance_plans p join trucks t on t.id = p.truck_id where p.active order by 2"),
    shops: await q<{ id: number; name: string }>("select id, name from shops where active order by name"),
  }), "maintenance.view", "fleet.view");
  const canEdit = has(d.u, "maintenance.edit", "maintenance.create");
  const sel = d.trucks.find((t) => t.id === truck);
  const counts = { overdue: d.due.filter((x) => x.status === "overdue").length, soon: d.due.filter((x) => x.status === "due_soon").length };
  return (
    <>
      <LiveRefresh topics={["fleet"]} wait={3000} />
      <PageHeader title={sel ? `Maintenance · truck ${sel.unit_no}` : "Maintenance"} showFilters={false}>
        {sel && <Link className="btn" href="/maintenance">All trucks</Link>}
      </PageHeader>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      <div className="row" style={{ marginBottom: 12, gap: 8 }}>
        <span className="badge high">{counts.overdue} overdue</span><span className="badge med">{counts.soon} due soon</span>
        <span className="badge">{d.open.length} in the shop now</span>
        <span className="spacer" />
        <span className="small muted">Miles come from GPS/ELD odometer when connected, otherwise from service records.</span>
      </div>

      <div className="grid g2" style={{ gridTemplateColumns: "minmax(0,2fr) minmax(280px,1fr)" }}>
        <div className="stack">
          <div className="panel">
            <h2>Schedules</h2>
            {d.due.length === 0 ? <div className="empty"><b>No schedules yet</b>Add oil changes, PM services and inspections on the right — ABN reminds you before they&apos;re due.</div> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Truck</th><th>Service</th><th>Every</th><th>Last done</th><th>Next due</th><th>Status</th><th /></tr></thead>
                <tbody>{d.due.map((x) => (
                  <tr key={x.plan_id}>
                    <td><Link href={`/maintenance?truck=${x.truck_id}`}>{x.unit_no}</Link></td><td>{x.title}</td>
                    <td className="small">{[x.every_miles && `${num(x.every_miles)} mi`, x.every_days && `${x.every_days} days`].filter(Boolean).join(" / ")}</td>
                    <td className="small">{x.last_done_on ? date(x.last_done_on) : "—"}{x.last_done_miles ? ` · ${num(x.last_done_miles)} mi` : ""}</td>
                    <td className="small">{[x.miles_left != null && `${num(Math.round(x.miles_left))} mi left`, x.days_left != null && `${x.days_left} days`].filter(Boolean).join(" · ") || "—"}</td>
                    <td><span className={`badge ${TONE[x.status]?.[0] ?? ""}`}>{TONE[x.status]?.[1] ?? x.status}</span></td>
                    <td>{canEdit && <form action={stopPlan.bind(null, x.plan_id)}><button className="small" title="Stop this schedule">Turn off</button></form>}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </div>

          <div className="panel">
            <h2>In the shop now</h2>
            {d.open.length === 0 ? <p className="muted small">No open service jobs.</p> : (
              <div className="table-wrap"><table><tbody>{d.open.map((r) => (
                <tr key={r.id}>
                  <td><b>{r.unit_no}</b></td><td>{r.title}<div className="small muted">{LABEL[r.kind] ?? r.kind}{r.shop ? ` · ${r.shop}` : ""} · since {date(r.opened_on)} ({r.days} d){r.out_of_service ? " · can't be dispatched" : ""}</div></td>
                  <td>{canEdit && (
                    <form action={closeService.bind(null, r.id)} className="row">
                      <input type="date" name="closed_on" aria-label="Finished on" />
                      <input name="cost" placeholder="Final cost $" aria-label="Final cost" style={{ width: 110 }} />
                      <input name="odometer" placeholder="Odometer" aria-label="Odometer" style={{ width: 100 }} />
                      <button className="small primary">Done</button>
                    </form>)}</td>
                </tr>))}</tbody></table></div>
            )}
          </div>

          <div className="panel">
            <h2>Service history</h2>
            {d.history.length === 0 ? <p className="muted small">Nothing recorded yet.</p> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Done</th><th>Truck</th><th>Work</th><th>Shop</th><th className="num">Odometer</th><th className="num">Cost</th></tr></thead>
                <tbody>{d.history.map((r) => (
                  <tr key={r.id}><td className="small">{date(r.closed_on!)}</td><td>{r.unit_no}</td><td>{r.title}<div className="small faint">{LABEL[r.kind] ?? r.kind}</div></td>
                    <td className="small">{r.shop ?? "—"}</td><td className="num small">{r.odometer ? num(r.odometer) : "—"}</td><td className="num">{moneyExact(r.cost_cents)}</td></tr>))}</tbody>
              </table></div>
            )}
          </div>

          <div className="panel">
            <h2>Last 12 months by truck</h2>
            <table><thead><tr><th>Truck</th><th className="num">Jobs</th><th className="num">Days out of service</th><th className="num">Cost</th></tr></thead>
              <tbody>{d.costs.map((c) => <tr key={c.truck_id}><td><Link href={`/maintenance?truck=${c.truck_id}`}>{c.unit_no}</Link></td><td className="num">{c.jobs}</td><td className="num">{c.down_days}</td><td className="num">{moneyExact(c.cost_cents)}</td></tr>)}</tbody></table>
          </div>
        </div>

        {canEdit && (
          <div className="stack">
            <div className="panel">
              <h2>Record service or repair</h2>
              <form action={openService} className="stack mt">
                <select name="truck_id" required defaultValue={truck ?? ""} aria-label="Truck"><option value="" disabled>Truck…</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}</option>)}</select>
                <input name="title" placeholder="What was done (e.g. Oil change, Replaced brake chamber)" aria-label="Work" required />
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
              <ul className="small muted">{d.shops.map((s) => <li key={s.id}>{s.name}</li>)}</ul>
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
