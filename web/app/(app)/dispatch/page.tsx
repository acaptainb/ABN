import Link from "next/link";
import { db, has } from "@/lib/auth";
import { money } from "@/lib/format";
import { ACTIVE } from "@/lib/dispatch";
import { OPEN_LOADS_SQL, type Card } from "@/components/LoadCard";
import { PageHeader } from "@/components/PageHeader";
import { DispatchBoard, type SerializedCard } from "./DispatchBoard";
import { IconPlus, IconTruck, IconRoute, IconAlertTriangle, IconClock } from "@tabler/icons-react";

export const metadata = { title: "Dispatch" };

const serialize = (c: Card): SerializedCard => ({
  ...c,
  first_appt: c.first_appt ? c.first_appt.toISOString() : null,
  last_appt: c.last_appt ? c.last_appt.toISOString() : null,
  next_appt: c.next_appt ? c.next_appt.toISOString() : null,
});

export default async function Dispatch(props: PageProps<"/dispatch">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const cards = await q<Card>(OPEN_LOADS_SQL);
    const trucks = await q<{ truck_id: number; unit_no: string; status: string; drivers: string | null; load_number: string | null; active_load_id: number | null; driver_id: number | null }>(
      `select s.truck_id, s.unit_no, s.status, s.drivers, s.load_number, s.active_load_id,
              (select a.person_id from truck_assignments a where a.truck_id = s.truck_id and current_date between a.start_date and coalesce(a.end_date, 'infinity') order by a.seat limit 1) driver_id
         from truck_status_now s order by s.unit_no`);
    const drivers = await q<{ id: number; full_name: string }>(
      "select id, full_name from people where active and status = 'active' order by full_name");
    const [today] = await q<{ delivered: number; revenue: number }>(
      "select count(*)::int delivered, coalesce(sum(revenue_cents),0)::bigint revenue from loads where delivered_at >= date_trunc('day', now() at time zone 'America/Chicago') at time zone 'America/Chicago'");
    return { u, cards, trucks, drivers, today };
  }, "dispatch.view");

  const active = d.cards.filter((c) => ACTIVE.includes(c.dispatch_status)).map(serialize);
  const unassigned = d.cards.filter((c) => ["new", "available"].includes(c.dispatch_status)).map(serialize);
  const attention = d.cards.filter((c) => c.late_stops > 0 || c.dispatch_status === "on_hold" || c.dispatch_status === "delivered").map(serialize);
  const avail = d.trucks.filter((t) => t.status === "available");
  const counts = {
    on_load: d.trucks.filter((t) => t.status === "on_load").length,
    available: avail.length,
    shop: d.trucks.filter((t) => t.status === "maintenance").length,
    out: d.trucks.filter((t) => ["out_of_service", "inactive"].includes(t.status)).length,
  };

  return (
    <>
      <PageHeader title="Dispatch" showFilters={false}>
        <Link className="btn" href="/dispatch/week">This week</Link>
        <Link className="btn" href="/dispatch/reconcile">Reconcile</Link>
        <Link className="btn" href="/dispatch/facilities">Facilities</Link>
        <Link className="btn" href="/dispatch/loads">All loads</Link>
        {has(d.u, "dispatch.create", "dispatch.edit") && (
          <Link className="btn primary" href="/dispatch/loads/new">
            <IconPlus size={15} /> New load
          </Link>
        )}
      </PageHeader>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}

      <div className="grid g4" style={{ marginBottom: 12 }}>
        <div className="stat-chip">
          <span className="ico"><IconRoute size={16} /></span>
          <div><b>{active.length}</b><div className="small muted">active loads</div></div>
        </div>
        <div className="stat-chip">
          <span className="ico"><IconTruck size={16} /></span>
          <div><b>{counts.on_load} / {d.trucks.length}</b><div className="small muted">on load · {counts.available} ready</div></div>
        </div>
        <div className="stat-chip">
          <span className="ico" style={{ background: "var(--loss-soft)", color: "var(--loss)" }}><IconAlertTriangle size={16} /></span>
          <div><b>{active.filter((c) => c.late_stops).length}</b><div className="small muted">running late</div></div>
        </div>
        <div className="stat-chip">
          <span className="ico" style={{ background: "var(--profit-soft)", color: "var(--profit)" }}><IconClock size={16} /></span>
          <div><b>{d.today.delivered}</b><div className="small muted">delivered today · {money(Number(d.today.revenue), { compact: true })}</div></div>
        </div>
      </div>

      <DispatchBoard
        active={active}
        unassigned={unassigned}
        attention={attention}
        avail={avail}
        allTrucks={d.trucks}
        drivers={d.drivers}
        canEdit={has(d.u, "dispatch.edit")}
        isOwner={d.u.isOwner}
        shopCount={counts.shop}
        outCount={counts.out}
      />
    </>
  );
}
