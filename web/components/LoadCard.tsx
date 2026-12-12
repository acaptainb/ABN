import Link from "next/link";
import { money, dateTime, timeOnly } from "@/lib/format";
import { PROGRESS, STATUS_LABEL, statusTone, type LoadStatus } from "@/lib/dispatch";

export type Card = {
  id: number; load_number: string | null; trip_id: string | null; dispatch_status: LoadStatus; customer: string | null; revenue_cents: number;
  unit_no: string | null; truck_id: number | null; driver: string | null;
  first_city: string | null; first_state: string | null; first_appt: Date | null; last_city: string | null; last_state: string | null; last_appt: Date | null;
  late_stops: number; next_appt: Date | null; next_kind: string | null; next_city: string | null;
};

/** Open loads with first/last/next stop and late count (dispatch board + dashboard). */
export const OPEN_LOADS_SQL = `select l.id, l.load_number, l.trip_id, l.dispatch_status, c.name customer, l.revenue_cents, t.unit_no, l.truck_id, p.full_name driver,
              f.city first_city, f.state first_state, f.appt_start first_appt, z.city last_city, z.state last_state, coalesce(z.appt_end, z.appt_start) last_appt,
              (select count(*)::int from load_stops s where s.load_id = l.id and s.arrived_at is null and coalesce(s.appt_end, s.appt_start) < now()) late_stops,
              nx.appt_start next_appt, nx.kind next_kind, nx.city next_city
         from loads l
         left join customers c on c.id = l.customer_id left join trucks t on t.id = l.truck_id left join people p on p.id = l.person_id
         left join lateral (select * from load_stops s where s.load_id = l.id order by seq limit 1) f on true
         left join lateral (select * from load_stops s where s.load_id = l.id order by seq desc limit 1) z on true
         left join lateral (select * from load_stops s where s.load_id = l.id and s.departed_at is null order by seq limit 1) nx on true
        where l.dispatch_status in ('new','available','assigned','dispatched','in_transit','at_pickup','picked_up','at_delivery','delivered','on_hold')
        order by coalesce(nx.appt_start, f.appt_start) nulls last, l.id`;

export function LoadCard({ c, compact }: { c: Card; compact?: boolean }) {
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
