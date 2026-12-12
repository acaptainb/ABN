import Link from "next/link";
import { db, has } from "@/lib/auth";
import { money } from "@/lib/format";
import { ACTIVE } from "@/lib/dispatch";
import { LoadCard, OPEN_LOADS_SQL, type Card } from "@/components/LoadCard";
import { PageHeader } from "@/components/PageHeader";
import { IconPlus, IconTruck, IconRoute, IconAlertTriangle, IconClock } from "@tabler/icons-react";

export const metadata = { title: "Dispatch" };



export default async function Dispatch(props: PageProps<"/dispatch">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const cards = await q<Card>(OPEN_LOADS_SQL);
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

      <div className="grid ops3 dispatch3">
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

