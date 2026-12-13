import Link from "next/link";
import { dateTime, moneyExact, num } from "@/lib/format";
import { assignTruck } from "../../actions";

export type Suggestion = {
  truck_id: number; unit_no: string; drivers: string | null; person_id: number | null; from_where: string; from_source: string | null;
  empty_miles: number | null; eta_pickup: Date | null; can_make_it: boolean | null; blockers: string[]; warnings: string[]; profit_per_day_cents: number | null;
};

/** Ranked trucks for this load (plain rules — distance, conflicts, expiring papers; the dispatcher decides). */
export function Suggestions({ loadId, rows, canEdit, currentTruck }: { loadId: number; rows: Suggestion[]; canEdit: boolean; currentTruck: number | null }) {
  const shown = rows.slice(0, 6);
  return (
    <div className="panel">
      <div className="panel-head"><h2>Suggested trucks</h2><span className="small faint">closest first · estimates</span></div>
      {shown.length === 0 ? <p className="small muted">No active trucks.</p> : (
        <table className="mt"><tbody>{shown.map((s) => (
          <tr key={s.truck_id} style={{ opacity: s.blockers.length ? 0.55 : 1 }}>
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
                <form action={assignTruck.bind(null, loadId, s.truck_id, s.person_id)}>
                  <button className="small" title={s.blockers.length ? "Has a conflict — check before assigning" : "Assign this truck and its driver"}>Assign</button>
                </form>
              )}
            </td>
          </tr>))}</tbody></table>
      )}
      <p className="small faint mt">Empty miles are straight-line × 1.18 from the truck&apos;s live GPS or its last delivery. Arrival time includes required breaks.</p>
    </div>
  );
}
