import Link from "next/link";
import { money, dateTime, timeOnly } from "@/lib/format";
import { PROGRESS, STATUS_LABEL, statusTone, type LoadStatus } from "@/lib/dispatch";

export type Card = {
  id: number; batch_id: number | null; load_number: string | null; trip_id: string | null; dispatch_status: LoadStatus; customer: string | null; revenue_cents: number;
  unit_no: string | null; truck_id: number | null; driver: string | null;
  first_city: string | null; first_state: string | null; first_appt: Date | null; last_city: string | null; last_state: string | null; last_appt: Date | null;
  late_stops: number; next_appt: Date | null; next_kind: string | null; next_city: string | null;
};

/** Open loads with first/last/next stop and late count (dispatch board + dashboard). */
export const OPEN_LOADS_SQL = `select l.id, l.batch_id, l.load_number, l.trip_id, l.dispatch_status, c.name customer, l.revenue_cents, t.unit_no, l.truck_id, p.full_name driver,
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
    <Link
      href={`/dispatch/loads/${c.id}`}
      className="block rounded-md border border-[#27272A] bg-[#09090B] p-3 text-zinc-100 transition-colors hover:border-zinc-700 hover:bg-[#18181B]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-xs font-semibold text-zinc-100">#{c.load_number ?? c.trip_id}</span>
          <span className={`badge ${statusTone(c.dispatch_status)}`}>{STATUS_LABEL[c.dispatch_status]}</span>
        </span>
        <span className="font-mono text-xs font-medium tabular-nums text-zinc-200">{money(c.revenue_cents)}</span>
      </div>
      <div className="mt-2 flex items-start justify-between gap-2 text-xs">
        <div className="min-w-0">
          <div className="font-medium text-zinc-200 truncate">
            {c.first_city ?? "—"}{c.first_state ? `, ${c.first_state}` : ""}
          </div>
          <div className="font-mono text-[11px] tabular-nums text-zinc-500">{c.first_appt ? dateTime(c.first_appt) : "no appt"}</div>
        </div>
        <div className="min-w-0 text-right">
          <div className="font-medium text-zinc-200 truncate">
            {c.last_city ?? "—"}{c.last_state ? `, ${c.last_state}` : ""}
          </div>
          <div className="font-mono text-[11px] tabular-nums text-zinc-500">{c.last_appt ? dateTime(c.last_appt) : "no appt"}</div>
        </div>
      </div>
      {!compact && (
        <>
          <div className="mt-2.5 h-1 w-full overflow-hidden rounded-sm bg-[#18181B]">
            <div className="h-full bg-blue-500 transition-all" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span className="truncate font-mono">
              {c.unit_no ? `TRK ${c.unit_no}` : "no truck"} · {c.driver ?? "no driver"}
            </span>
            {c.late_stops ? (
              <span className="font-medium text-rose-400">late</span>
            ) : c.next_appt ? (
              <span className="font-mono tabular-nums text-zinc-500">
                next: {c.next_kind} {c.next_city} {timeOnly(c.next_appt)}
              </span>
            ) : null}
          </div>
        </>
      )}
      {c.customer && <div className="mt-1 truncate text-[11px] text-zinc-500">{c.customer}</div>}
    </Link>
  );
}
