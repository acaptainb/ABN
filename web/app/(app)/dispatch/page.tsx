import Link from "next/link";
import { db, has } from "@/lib/auth";
import { money, dateTime, timeOnly } from "@/lib/format";
import { ACTIVE, PROGRESS, STATUS_LABEL, statusTone, type LoadStatus } from "@/lib/dispatch";
import { PageHeader } from "@/components/PageHeader";
import { IconPlus, IconTruck, IconRoute, IconAlertTriangle, IconClock } from "@tabler/icons-react";

export const metadata = { title: "Dispatch" };

type Card = {
  id: number; load_number: string | null; trip_id: string | null; dispatch_status: LoadStatus; customer: string | null; revenue_cents: number;
  unit_no: string | null; truck_id: number | null; driver: string | null;
  first_city: string | null; first_state: string | null; first_appt: Date | null; last_city: string | null; last_state: string | null; last_appt: Date | null;
  late_stops: number; next_appt: Date | null; next_kind: string | null; next_city: string | null;
};

export default async function Dispatch(props: PageProps<"/dispatch">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const cards = await q<Card>(
      `select l.id, l.load_number, l.trip_id, l.dispatch_status, c.name customer, l.revenue_cents, t.unit_no, l.truck_id, p.full_name driver,
              f.city first_city, f.state first_state, f.appt_start first_appt, z.city last_city, z.state last_state, coalesce(z.appt_end, z.appt_start) last_appt,
              (select count(*)::int from load_stops s where s.load_id = l.id and s.arrived_at is null and coalesce(s.appt_end, s.appt_start) < now()) late_stops,
              nx.appt_start next_appt, nx.kind next_kind, nx.city next_city
         from loads l
         left join customers c on c.id = l.customer_id left join trucks t on t.id = l.truck_id left join people p on p.id = l.person_id
         left join lateral (select * from load_stops s where s.load_id = l.id order by seq limit 1) f on true
         left join lateral (select * from load_stops s where s.load_id = l.id order by seq desc limit 1) z on true
         left join lateral (select * from load_stops s where s.load_id = l.id and s.departed_at is null order by seq limit 1) nx on true
        where l.dispatch_status in ('new','available','assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery','delivered','on_hold')
        order by coalesce(nx.appt_start, f.appt_start) nulls last, l.id`);
    const trucks = await q<{ truck_id: number; unit_no: string; status: string; drivers: string | null; load_number: string | null; active_load_id: number | null }>(
      "select truck_id, unit_no, status, drivers, load_number, active_load_id from truck_status_now order by unit_no");
    const [today] = await q<{ delivered: number; revenue: number }>(
      "select count(*)::int delivered, coalesce(sum(revenue_cents),0)::bigint revenue from loads where delivered_at >= date_trunc('day', now() at time zone 'America/Chicago') at time zone 'America/Chicago'");
    return { u, cards, trucks, today };
  }, "dispatch.view");
  const active = d.cards.filter((c) => ACTIVE.includes(c.dispatch_status));
  const unassigned = d.cards.filter((c) => ["new", "available"].includes(c.dispatch_status));
  const attention = d.cards.filter((c) => c.late_stops > 0 || c.dispatch_status === "on_hold" || (c.dispatch_status === "delivered"));
  const avail = d.trucks.filter((t) => t.status === "available");
  const counts = {
    on_load: d.trucks.filter((t) => t.status === "on_load").length, available: avail.length,
    shop: d.trucks.filter((t) => t.status === "maintenance").length, out: d.trucks.filter((t) => ["out_of_service", "inactive"].includes(t.status)).length,
  };
  return (
    <>
      <PageHeader title="Dispatch" showFilters={false}>
        <Link className="btn" href="/dispatch/loads">All loads</Link>
        {has(d.u, "dispatch.create", "dispatch.edit") && <Link className="btn primary" href="/dispatch/loads/new"><IconPlus size={16} /> New load</Link>}
      </PageHeader>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}

      <div className="grid g4" style={{ marginBottom: 14 }}>
        <div className="stat-chip"><span className="ico"><IconRoute size={17} /></span><div><b>{active.length}</b><div className="small muted">active loads</div></div></div>
        <div className="stat-chip"><span className="ico"><IconTruck size={17} /></span><div><b>{counts.on_load} / {d.trucks.length}</b><div className="small muted">trucks on a load · {counts.available} available</div></div></div>
        <div className="stat-chip"><span className="ico" style={{ background: "var(--loss-soft)", color: "var(--loss)" }}><IconAlertTriangle size={17} /></span><div><b>{active.filter((c) => c.late_stops).length}</b><div className="small muted">running late</div></div></div>
        <div className="stat-chip"><span className="ico" style={{ background: "var(--profit-soft)", color: "var(--profit)" }}><IconClock size={17} /></span><div><b>{d.today.delivered}</b><div className="small muted">delivered today · {money(Number(d.today.revenue), { compact: true })}</div></div></div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "minmax(0,1fr) minmax(0,1.6fr) minmax(0,1fr)" }}>
        <div className="panel">
          <div className="panel-head"><h2>Available trucks</h2><span className="badge ok">{avail.length}</span></div>
          {avail.length === 0 ? <p className="muted small">No trucks free right now.</p> : (
            <div className="stack" style={{ gap: 8 }}>{avail.map((t) => (
              <Link key={t.truck_id} href={`/trucks/${t.truck_id}`} className="row" style={{ color: "var(--text)", justifyContent: "space-between", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 10 }}>
                <span><span className="dot-status green" /> <b>{t.unit_no}</b></span><span className="small muted">{t.drivers ?? <span className="neg">no driver</span>}</span>
              </Link>))}</div>
          )}
          {counts.shop + counts.out > 0 && <p className="small muted mt">{counts.shop} in the shop · {counts.out} out of service</p>}
        </div>

        <div className="panel">
          <div className="panel-head"><h2>Active loads</h2><span className="badge live">{active.length} live</span></div>
          {active.length === 0 ? <div className="empty"><b>No active loads</b>Create a load and assign a truck to see it here.</div> : (
            <div className="stack" style={{ gap: 10 }}>{active.map((c) => <LoadCard key={c.id} c={c} />)}</div>
          )}
        </div>

        <div className="stack">
          <div className="panel">
            <div className="panel-head"><h2>Needs a truck</h2><span className="badge info">{unassigned.length}</span></div>
            {unassigned.length === 0 ? <p className="muted small">Every load has a truck.</p> : <div className="stack" style={{ gap: 10 }}>{unassigned.map((c) => <LoadCard key={c.id} c={c} compact />)}</div>}
          </div>
          <div className="panel">
            <div className="panel-head"><h2>Needs attention</h2><span className="badge warn">{attention.length}</span></div>
            {attention.length === 0 ? <p className="muted small">Nothing late, on hold or waiting to be completed.</p> : (
              <div className="stack" style={{ gap: 8 }}>{attention.map((c) => (
                <Link key={c.id} href={`/dispatch/loads/${c.id}`} className="small" style={{ color: "var(--text)" }}>
                  <b>{c.load_number ?? c.trip_id}</b> · {c.late_stops ? <span className="neg">{c.late_stops} stop(s) late</span> : c.dispatch_status === "on_hold" ? "on hold" : "delivered — paperwork and complete"}
                </Link>))}</div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function LoadCard({ c, compact }: { c: Card; compact?: boolean }) {
  const pct = PROGRESS[c.dispatch_status] * 100;
  return (
    <Link href={`/dispatch/loads/${c.id}`} style={{ display: "block", color: "var(--text)", border: "1px solid var(--line)", borderRadius: 12, padding: 12, background: "rgba(8,18,38,.45)" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span><b>#{c.load_number ?? c.trip_id}</b> <span className={`badge ${statusTone(c.dispatch_status)}`}>{STATUS_LABEL[c.dispatch_status]}</span></span>
        <span className="num small">{money(c.revenue_cents)}</span>
      </div>
      <div className="row mt" style={{ marginTop: 8, justifyContent: "space-between", alignItems: "flex-start" }}>
        <div><b>{c.first_city ?? "—"}</b>{c.first_state ? `, ${c.first_state}` : ""}<div className="small muted">{c.first_appt ? dateTime(c.first_appt) : "no appt"}</div></div>
        <div style={{ textAlign: "right" }}><b>{c.last_city ?? "—"}</b>{c.last_state ? `, ${c.last_state}` : ""}<div className="small muted">{c.last_appt ? dateTime(c.last_appt) : "no appt"}</div></div>
      </div>
      {!compact && (
        <>
          <div className="bar-track" style={{ marginTop: 10, height: 5 }}><div className="bar-fill" style={{ width: `${pct}%` }} /></div>
          <div className="row small muted" style={{ marginTop: 6, justifyContent: "space-between" }}>
            <span>{c.unit_no ? `Truck ${c.unit_no}` : "no truck"} · {c.driver ?? "no driver"}</span>
            {c.late_stops ? <span className="neg">late</span> : c.next_appt ? <span>next: {c.next_kind} {c.next_city} {timeOnly(c.next_appt)}</span> : null}
          </div>
        </>
      )}
      {c.customer && <div className="small faint" style={{ marginTop: 4 }}>{c.customer}</div>}
    </Link>
  );
}
