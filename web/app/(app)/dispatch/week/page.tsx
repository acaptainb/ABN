import Link from "next/link";
import { db } from "@/lib/auth";
import { STATUS_LABEL, statusTone, type LoadStatus } from "@/lib/dispatch";
import { date, money } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Weekly Fleet Board" };

type TruckRow = {
  id: number;
  unit_no: string;
};

type WeekLoadRow = {
  id: number;
  truck_id: number;
  pu_date: string;
  del_date: string | null;
  dispatch_status: LoadStatus;
  load_number: string | null;
  trip_id: string | null;
  origin_state: string | null;
  dest_state: string | null;
  revenue_cents: number;
};

function parseWeekParam(raw: string | string[] | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const dt = new Date(`${trimmed}T12:00:00Z`);
  if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== trimmed) return null;
  return trimmed;
}

function addDays(iso: string, days: number): string {
  const dt = new Date(`${iso}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export default async function DispatchWeekPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await props.searchParams;
  const wantWeek = parseWeekParam(sp.week);

  const d = await db(async (q) => {
    const [{ monday, sunday, today }] = await q<{
      monday: string;
      sunday: string;
      today: string;
    }>(
      `select date_trunc('week', coalesce($1::date, t))::date::text as monday,
              (date_trunc('week', coalesce($1::date, t))::date + 6)::text as sunday,
              t::text as today
         from (select (now() at time zone 'America/Chicago')::date as t) x`,
      [wantWeek],
    );

    const [trucks, loads] = await Promise.all([
      q<TruckRow>("select id, unit_no from trucks where active order by unit_no"),
      q<WeekLoadRow>(
        `select id,
                truck_id,
                pu_date::text as pu_date,
                del_date::text as del_date,
                dispatch_status,
                load_number,
                trip_id,
                origin_state,
                dest_state,
                revenue_cents
           from loads
          where truck_id is not null
            and dispatch_status <> 'cancelled'
            and pu_date is not null
            and pu_date <= $2::date
            and coalesce(del_date, pu_date) >= $1::date
          order by pu_date, id`,
        [monday, sunday],
      ),
    ]);

    return { monday, sunday, today, trucks, loads };
  }, "dispatch.view");

  const days = Array.from({ length: 7 }, (_, i) => {
    const iso = addDays(d.monday, i);
    const dt = new Date(`${iso}T12:00:00Z`);
    return {
      iso,
      weekday: dt.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
      dayLabel: dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
    };
  });

  const prevWeek = addDays(d.monday, -7);
  const nextWeek = addDays(d.monday, 7);
  const isCurrentWeek = days.some((day) => day.iso === d.today);

  const cellMap = new Map<string, WeekLoadRow[]>();
  const activeTruckIds = new Set(d.trucks.map((t) => t.id));
  const coveredLoadIds = new Set<number>();
  let totalRevenueCents = 0;

  for (const load of d.loads) {
    if (!activeTruckIds.has(load.truck_id)) continue;
    const start = load.pu_date;
    const end = load.del_date && load.del_date >= load.pu_date ? load.del_date : load.pu_date;
    let matched = false;
    for (const day of days) {
      if (start <= day.iso && day.iso <= end) {
        const key = `${load.truck_id}:${day.iso}`;
        const list = cellMap.get(key);
        if (list) list.push(load);
        else cellMap.set(key, [load]);
        matched = true;
      }
    }
    if (matched && !coveredLoadIds.has(load.id)) {
      coveredLoadIds.add(load.id);
      totalRevenueCents += Number(load.revenue_cents);
    }
  }

  let openSlots = 0;
  for (const truck of d.trucks) {
    for (const day of days) {
      if (!cellMap.has(`${truck.id}:${day.iso}`)) openSlots++;
    }
  }

  return (
    <>
      <PageHeader title="Weekly Fleet Board" showFilters={false}>
        <Link className="btn" href={`/dispatch/week?week=${prevWeek}`}>← Prev week</Link>
        {!isCurrentWeek && <Link className="btn" href="/dispatch/week">This week</Link>}
        <Link className="btn" href={`/dispatch/week?week=${nextWeek}`}>Next week →</Link>
        <Link className="btn" href="/dispatch">Dispatch</Link>
      </PageHeader>

      <div className="panel">
        <div className="panel-head">
          <h2>{date(d.monday)} – {date(d.sunday)}</h2>
          <span className="small muted">
            {d.trucks.length} active trucks · {coveredLoadIds.size} loads · {openSlots} open days ·{" "}
            <span className="mono">{money(totalRevenueCents)}</span>
          </span>
        </div>

        {d.trucks.length === 0 ? (
          <div className="empty">
            <b>No active trucks</b>
            Add or activate a truck to see the weekly schedule.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ minWidth: 96 }}>Truck</th>
                  {days.map((day) => {
                    const isToday = day.iso === d.today;
                    return (
                      <th
                        key={day.iso}
                        style={{
                          minWidth: 136,
                          ...(isToday
                            ? { color: "var(--accent-2)", borderBottomColor: "var(--accent)" }
                            : undefined),
                        }}
                      >
                        {day.weekday} · {day.dayLabel}
                        {isToday && <span className="small"> (Today)</span>}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {d.trucks.map((truck) => (
                  <tr key={truck.id}>
                    <td style={{ verticalAlign: "top" }}>
                      <Link href={`/trucks/${truck.id}`} className="mono" style={{ fontWeight: 600 }}>
                        {truck.unit_no}
                      </Link>
                    </td>
                    {days.map((day) => {
                      const cellLoads = cellMap.get(`${truck.id}:${day.iso}`) ?? [];
                      return (
                        <td key={day.iso} style={{ verticalAlign: "top" }}>
                          {cellLoads.length === 0 ? (
                            <span className="badge">Open</span>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              {cellLoads.map((load) => {
                                const ref = load.load_number ?? load.trip_id ?? String(load.id);
                                const lane =
                                  load.origin_state || load.dest_state
                                    ? `${load.origin_state ?? "—"} → ${load.dest_state ?? "—"}`
                                    : null;
                                const statusLabel =
                                  (STATUS_LABEL as Record<string, string>)[load.dispatch_status] ??
                                  load.dispatch_status;
                                return (
                                  <Link
                                    key={load.id}
                                    href={`/dispatch/loads/${load.id}`}
                                    style={{
                                      display: "block",
                                      padding: "6px 8px",
                                      borderRadius: 6,
                                      border: "1px solid var(--line)",
                                      background: "var(--bg)",
                                      color: "var(--text)",
                                    }}
                                  >
                                    <div
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        gap: 6,
                                      }}
                                    >
                                      <span className="mono" style={{ fontWeight: 600 }}>
                                        #{ref}
                                      </span>
                                      <span className="mono small">
                                        {money(Number(load.revenue_cents))}
                                      </span>
                                    </div>
                                    <div
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        gap: 6,
                                        marginTop: 4,
                                      }}
                                    >
                                      <span className="small muted">{lane ?? "—"}</span>
                                      <span className={`badge ${statusTone(load.dispatch_status)}`}>
                                        {statusLabel}
                                      </span>
                                    </div>
                                  </Link>
                                );
                              })}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
