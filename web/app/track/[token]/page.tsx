import type { Metadata } from "next";
import { anon } from "@/lib/db";
import { STATUS_LABEL, PROGRESS, type LoadStatus } from "@/lib/dispatch";
import { dateTime } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Live Load Tracking",
  robots: { index: false, follow: false },
};

type TrackStop = {
  seq: number;
  kind: string;
  facility: string | null;
  city: string;
  state: string;
  appt_start: string | null;
  appt_end: string | null;
  arrived_at: string | null;
  departed_at: string | null;
  eta: string | null;
};

type TrackData = {
  load_number: string;
  carrier: string;
  usdot: string | null;
  status: LoadStatus;
  delivered_at: string | null;
  expires_at: string;
  position: { lat: number; lon: number; at: string } | null;
  stops: TrackStop[];
};

export default async function BrokerTrackPage(props: PageProps<"/track/[token]">) {
  const { token } = await props.params;
  const [row] = await anon<{ data: TrackData | null }>("select app.broker_track($1) data", [token]).catch(() => [{ data: null }]);
  const d = row?.data;

  if (!d) {
    return (
      <main className="min-h-screen bg-[#09090B] text-zinc-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-lg border border-[#27272A] bg-[#111114] p-6 text-center space-y-2">
          <h1 className="text-base font-semibold text-zinc-100">Tracking link not valid</h1>
          <p className="text-xs text-zinc-400">
            This live tracking link may have expired, been turned off by dispatch, or does not match a load.
          </p>
        </div>
      </main>
    );
  }

  const pct = Math.round((PROGRESS[d.status] ?? 0) * 100);
  const label = STATUS_LABEL[d.status] ?? d.status.replace(/_/g, " ");

  return (
    <main className="min-h-screen bg-[#09090B] text-zinc-100 px-4 py-8">
      <div className="max-w-2xl mx-auto space-y-4">
        <header className="rounded-lg border border-[#27272A] bg-[#111114] p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                {d.carrier}{d.usdot ? ` · USDOT ${d.usdot}` : ""}
              </div>
              <h1 className="text-xl font-semibold text-zinc-100 font-mono mt-0.5">
                Load #{d.load_number}
              </h1>
            </div>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              {label}
            </span>
          </div>

          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
              <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
            </div>
            <div className="flex justify-between text-[11px] font-mono text-zinc-500">
              <span>{pct}% complete</span>
              <span>Link expires {dateTime(d.expires_at)}</span>
            </div>
          </div>

          {d.position && (
            <div className="rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
              <span className="text-zinc-300">
                Approximate GPS area (~0.7 mi):{" "}
                <span className="font-mono text-zinc-100">
                  {Number(d.position.lat).toFixed(2)}, {Number(d.position.lon).toFixed(2)}
                </span>
              </span>
              <span className="font-mono text-[11px] text-zinc-400">
                Updated {dateTime(d.position.at)}
              </span>
            </div>
          )}
        </header>

        <section className="rounded-lg border border-[#27272A] bg-[#111114] p-5 space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Route Progress</h2>
          <div className="divide-y divide-[#27272A]">
            {d.stops.map((s) => (
              <div key={s.seq} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        s.departed_at ? "bg-emerald-400" : s.arrived_at ? "bg-sky-400" : "bg-zinc-600"
                      }`}
                    />
                    <span className="text-sm font-medium text-zinc-100 capitalize">
                      #{s.seq} {s.kind} · {s.city}, {s.state}
                    </span>
                  </div>
                  {s.facility && <div className="text-xs text-zinc-400 pl-4">{s.facility}</div>}
                  <div className="text-[11px] font-mono text-zinc-500 pl-4">
                    Appt: {s.appt_start ? dateTime(s.appt_start) : "—"}
                    {s.appt_end ? ` – ${dateTime(s.appt_end)}` : ""}
                  </div>
                </div>
                <div className="text-right text-xs font-mono space-y-0.5 shrink-0">
                  {s.arrived_at && <div className="text-emerald-400">Arrived {dateTime(s.arrived_at)}</div>}
                  {s.departed_at && <div className="text-zinc-300">Departed {dateTime(s.departed_at)}</div>}
                  {!s.arrived_at && s.eta && <div className="text-sky-400">ETA {dateTime(s.eta)}</div>}
                  {!s.arrived_at && !s.eta && <div className="text-zinc-500">Scheduled</div>}
                </div>
              </div>
            ))}
          </div>
        </section>

        <footer className="text-center text-[11px] text-zinc-600">
          Read-only shipment status link · ABN Trucking OS
        </footer>
      </div>
    </main>
  );
}
