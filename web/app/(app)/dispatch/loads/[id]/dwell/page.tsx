import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PrintButton } from "./PrintButton";

export const metadata = { title: "GPS Dwell Proof" };

function fmtDuration(mins: number) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export default async function DwellProofPage(props: PageProps<"/dispatch/loads/[id]/dwell">) {
  const { id: raw } = await props.params;
  if (!/^\d{1,15}$/.test(raw)) notFound();
  const id = Number(raw);
  const d = await db(async (q) => {
    const [load] = await q<{
      id: number;
      load_number: string | null;
      trip_id: string | null;
      entity_name: string;
      usdot: string | null;
      mc: string | null;
      customer: string | null;
      unit_no: string | null;
      driver: string | null;
      truck_id: number | null;
    }>(
      `select l.id, l.load_number, l.trip_id, e.name entity_name, e.usdot, e.mc, c.name customer, t.unit_no, p.full_name driver, l.truck_id
         from loads l
         join entities e on e.id = l.entity_id
         left join customers c on c.id = l.customer_id
         left join trucks t on t.id = l.truck_id
         left join people p on p.id = l.person_id
        where l.id = $1`,
      [id],
    );
    if (!load) return null;

    const [freeRow] = await q<{ v: number }>(
      "select coalesce((select (value #>> '{}')::float8 from settings where key = 'detention_free_hours' limit 1), 2) v",
    );
    const freeMin = Math.round((freeRow?.v ?? 2) * 60);

    const stops = await q<{
      id: number;
      seq: number;
      kind: string;
      facility: string | null;
      address: string | null;
      city: string;
      state: string;
      appt_start: Date | null;
      appt_end: Date | null;
      arrived_at: Date | null;
      departed_at: Date | null;
      arrival_source: string | null;
      lat: number | null;
      lon: number | null;
    }>(
      `select id, seq, kind, facility, address, city, state, appt_start, appt_end, arrived_at, departed_at, arrival_source, lat::float8, lon::float8
         from load_stops where load_id = $1 order by seq`,
      [id],
    );

    const gpsByStop: Record<number, { ts: Date; lat: number; lon: number; speed_mph: number | null }[]> = {};
    if (load.truck_id) {
      for (const s of stops) {
        if (!s.arrived_at) continue;
        const endTs = s.departed_at ?? new Date();
        gpsByStop[s.id] = await q<{ ts: Date; lat: number; lon: number; speed_mph: number | null }>(
          `select ts, lat::float8, lon::float8, speed_mph::float8
             from gps_positions
            where truck_id = $1
              and ts >= $2::timestamptz - interval '15 minutes'
              and ts <= $3::timestamptz + interval '15 minutes'
            order by ts limit 60`,
          [load.truck_id, s.arrived_at, endTs],
        );
      }
    }

    return { load, freeMin, stops, gpsByStop };
  }, "dispatch.view", "finance.view");

  if (!d) notFound();
  const { load, freeMin, stops, gpsByStop } = d;

  return (
    <div style={{ maxWidth: 880, margin: "24px auto", padding: 24, background: "#fff", color: "#111", borderRadius: 8 }}>
      <style>{`@media print { .no-print, .sidebar, .appbar { display: none !important; } .shell { display: block !important; } .main { padding: 0 !important; } body { background: #fff !important; } }`}</style>

      <div className="no-print" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20, paddingBottom: 12, borderBottom: "1px solid #e5e7eb" }}>
        <Link href={`/dispatch/loads/${id}`} style={{ color: "#2563eb", fontSize: 13 }}>← Back to Load {load.load_number ?? load.trip_id}</Link>
        <PrintButton />
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, color: "#111" }}>GPS Dwell &amp; Detention Proof</h1>
          <div style={{ fontSize: 13, color: "#4b5563", marginTop: 4 }}>
            {load.entity_name}{load.usdot ? ` · USDOT ${load.usdot}` : ""}{load.mc ? ` · MC ${load.mc}` : ""}
          </div>
        </div>
        <div style={{ textAlign: "right", fontSize: 13, color: "#374151" }}>
          <div><b>Load:</b> {load.load_number ?? load.trip_id}</div>
          <div><b>Customer:</b> {load.customer ?? "—"}</div>
          <div><b>Truck / Driver:</b> {load.unit_no ?? "—"} · {load.driver ?? "—"}</div>
        </div>
      </div>

      <p style={{ fontSize: 12, color: "#4b5563", marginBottom: 16 }}>
        Detention calculation starts at the later of arrival or appointment start (free time: {fmtDuration(freeMin)}). Timestamps in America/Chicago.
      </p>

      {stops.map((s) => {
        const startAnchor = s.arrived_at && s.appt_start && s.arrived_at < s.appt_start ? s.appt_start : s.arrived_at;
        const endTs = s.departed_at ?? (s.arrived_at ? new Date() : null);
        const totalDwell = s.arrived_at && endTs ? Math.max(0, Math.round((endTs.getTime() - s.arrived_at.getTime()) / 60000)) : null;
        const detentionBase = startAnchor && endTs ? Math.max(0, Math.round((endTs.getTime() - startAnchor.getTime()) / 60000)) : null;
        const billableMin = detentionBase != null ? Math.max(0, detentionBase - freeMin) : 0;
        const pings = gpsByStop[s.id] ?? [];

        return (
          <div key={s.id} style={{ border: "1px solid #d1d5db", borderRadius: 6, padding: 14, marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", borderBottom: "1px solid #e5e7eb", paddingBottom: 8, marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 14, textTransform: "capitalize" }}>
                Stop #{s.seq} ({s.kind}) — {s.facility ?? `${s.city}, ${s.state}`}
              </div>
              <div style={{ fontFamily: "monospace", fontSize: 13, fontWeight: 600, color: billableMin > 0 ? "#b91c1c" : "#111" }}>
                {totalDwell != null ? `Total dwell: ${fmtDuration(totalDwell)}` : "Not arrived"}
                {billableMin > 0 ? ` · Billable detention: ${fmtDuration(billableMin)}` : ""}
              </div>
            </div>

            <div style={{ fontSize: 12, color: "#374151", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <div><b>Address:</b> {[s.address, `${s.city}, ${s.state}`].filter(Boolean).join(", ")}</div>
              <div><b>Appointment:</b> {s.appt_start ? dateTime(s.appt_start) : "—"}{s.appt_end ? ` – ${dateTime(s.appt_end)}` : ""}</div>
              <div><b>Arrived:</b> {s.arrived_at ? `${dateTime(s.arrived_at)} (${s.arrival_source ?? "manual"})` : "—"}</div>
              <div><b>Departed:</b> {s.departed_at ? dateTime(s.departed_at) : s.arrived_at ? "Still at facility" : "—"}</div>
            </div>

            {pings.length > 0 && (
              <details open style={{ marginTop: 10 }}>
                <summary style={{ fontSize: 12, fontWeight: 600, color: "#374151", cursor: "pointer" }}>
                  GPS Ping Log ({pings.length} recorded positions around stop window)
                </summary>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, fontFamily: "monospace", marginTop: 6 }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid #e5e7eb", textAlign: "left", color: "#6b7280" }}>
                      <th style={{ padding: "4px 6px" }}>Timestamp</th>
                      <th style={{ padding: "4px 6px" }}>Lat, Lon</th>
                      <th style={{ padding: "4px 6px", textAlign: "right" }}>Speed (mph)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pings.map((p, idx) => (
                      <tr key={idx} style={{ borderBottom: "1px solid #f3f4f6" }}>
                        <td style={{ padding: "3px 6px" }}>{dateTime(p.ts)}</td>
                        <td style={{ padding: "3px 6px" }}>{p.lat.toFixed(5)}, {p.lon.toFixed(5)}</td>
                        <td style={{ padding: "3px 6px", textAlign: "right" }}>{p.speed_mph != null ? p.speed_mph.toFixed(1) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}
