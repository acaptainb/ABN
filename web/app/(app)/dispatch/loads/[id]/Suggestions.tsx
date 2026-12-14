import Link from "next/link";
import { dateTime, moneyExact, num } from "@/lib/format";
import { allowAndAssignLoad, assignTruck } from "../../actions";

export type Suggestion = {
  truck_id: number; unit_no: string; drivers: string | null; person_id: number | null; from_where: string; from_source: string | null;
  empty_miles: number | null; eta_pickup: Date | null; can_make_it: boolean | null; blockers: string[]; warnings: string[]; profit_per_day_cents: number | null;
  expired: boolean;   // a paper is expired by pickup: only the owner can allow it. Other blockers (busy on another load) are the dispatcher's call
};

/** Ranked trucks for this load (plain rules — distance, conflicts, expiring papers; the dispatcher decides). */
export function Suggestions({
  loadId,
  rows,
  canEdit,
  isOwner = false,
  currentTruck,
}: {
  loadId: number;
  rows: Suggestion[];
  canEdit: boolean;
  isOwner?: boolean;
  currentTruck: number | null;
}) {
  const shown = rows.slice(0, 6);
  return (
    <div className="panel">
      <div className="panel-head"><h2>Suggested trucks</h2><span className="small faint">closest first · estimates</span></div>
      {shown.length === 0 ? <p className="small muted">No active trucks.</p> : (
        <table className="mt"><tbody>{shown.map((s) => (
          <tr key={s.truck_id} style={{ opacity: s.blockers.length ? 0.8 : 1 }}>
            <td style={{ verticalAlign: "top" }}>
              <Link href={`/trucks/${s.truck_id}`} className="font-mono font-semibold">{s.unit_no}</Link>
              {s.truck_id === currentTruck && <div className="small pos">assigned</div>}
            </td>
            <td>
              <div className="small">{s.drivers ?? "no driver"} · {s.from_where}</div>
              <div className="small muted font-mono">
                {s.empty_miles != null ? `${num(s.empty_miles)} empty mi` : "distance unknown"}
                {s.eta_pickup ? ` · at pickup ~${dateTime(s.eta_pickup)}` : ""}
                {s.can_make_it === false && <span className="neg"> · would miss appt</span>}
                {s.profit_per_day_cents != null && ` · ${moneyExact(s.profit_per_day_cents)}/d (90d)`}
              </div>
              {s.blockers.map((b) => <div key={b} className="small text-rose-400">✕ {b}</div>)}
              {s.warnings.map((w) => <div key={w} className="small text-amber-400">! {w}</div>)}
            </td>
            <td style={{ verticalAlign: "top" }}>
              {canEdit && s.truck_id !== currentTruck && (
                s.expired ? (
                  isOwner ? (
                    <form action={allowAndAssignLoad} className="stack" style={{ gap: 4, minWidth: 180 }}>
                      <input type="hidden" name="load_id" value={loadId} />
                      <input type="hidden" name="truck_id" value={s.truck_id} />
                      <input type="hidden" name="person_id" value={s.person_id ?? ""} />
                      <input type="hidden" name="redirect_to" value={`/dispatch/loads/${loadId}`} />
                      <input name="reason" minLength={5} required placeholder="Reason (5+ chars)…" className="small" />
                      <button className="small danger">Allow anyway</button>
                    </form>
                  ) : (
                    <span className="badge err" title="Expired compliance papers — owner must renew or allow anyway">Blocked</span>
                  )
                ) : (
                  <form action={assignTruck.bind(null, loadId, s.truck_id, s.person_id)}>
                    <button className="small" title={s.blockers.length ? "Has a conflict: check before assigning" : "Assign this truck and its driver"}>Assign</button>
                  </form>
                )
              )}
            </td>
          </tr>))}</tbody></table>
      )}
      <p className="small faint mt">Empty miles are straight-line × 1.18 from the truck&apos;s live GPS or its last delivery. Arrival time includes required breaks.</p>
    </div>
  );
}
