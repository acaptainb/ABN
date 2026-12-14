import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { TZ } from "@/lib/format";

/** A truck's GPS points for one day (company time zone), for the trail and history replay. */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "fleet.view", "dispatch.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const truckRaw = req.nextUrl.searchParams.get("truck") ?? "";
  const truck = /^\d{1,15}$/.test(truckRaw) ? Number(truckRaw) : 0;
  const day = req.nextUrl.searchParams.get("date") ?? "";
  if (!truck || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: "truck and date required" }, { status: 400 });
  const points = await withUser(u.id, async (q) => {
    const [tzRow] = await q<{ value: string }>("select value from settings where key = 'timezone'");
    const tz = tzRow?.value || TZ;
    return q<{ ts: Date; lat: number; lon: number; speed_mph: number | null }>(
      `with p as (select ts, lat::float8 lat, lon::float8 lon, speed_mph::float8 speed_mph, row_number() over (order by ts) rn, count(*) over () n
                    from gps_positions where truck_id = $1 and ts >= ($2::date::timestamp at time zone $3) and ts < (($2::date + 1)::timestamp at time zone $3))
       select ts, lat, lon, speed_mph from p where n <= 3000 or rn % ceil(n / 3000.0)::int = 0 or rn = n order by ts`, [truck, day, tz]);
  });
  return NextResponse.json({ points: points.map((p) => [p.ts.toISOString(), Number(p.lat), Number(p.lon), p.speed_mph]) });
}
