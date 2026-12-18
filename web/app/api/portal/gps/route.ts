import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Signed-in driver phone GPS point submission.
 * Never uses GPS_INGEST_TOKEN and never trusts truck_id or person_id from the client:
 * app.driver_gps_point resolves the truck from the authenticated driver's assignment
 * and validates coordinates, future timestamps, speed, jumps, and frequency.
 */
export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "portal.view") || !u.personId) {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const lat = numOrNull(body.lat);
  const lon = numOrNull(body.lon);
  const speedMph = numOrNull(body.speedMph ?? body.speed_mph);
  const heading = numOrNull(body.heading);
  const rawTs = body.ts ? String(body.ts) : new Date().toISOString();
  const parsedTs = Date.parse(rawTs);
  if (lat == null || lon == null || Number.isNaN(parsedTs)) {
    return NextResponse.json({ error: "Valid lat, lon, and timestamp required" }, { status: 400 });
  }

  try {
    const res = await withUser(u.id, async (q) => {
      const [row] = await q<{
        res: { accepted: boolean; reason?: string; truck_id?: number; unit_no?: string; ts?: string };
      }>("select app.driver_gps_point($1, $2, $3, $4, $5) as res", [
        new Date(parsedTs).toISOString(),
        lat,
        lon,
        speedMph,
        heading,
      ]);
      return row?.res;
    });

    if (!res?.accepted) {
      const reason = res?.reason ?? "rejected";
      const status = reason === "too_frequent" ? 429 : 422;
      return NextResponse.json(
        { ok: false, accepted: false, reason, error: `Location point rejected (${reason})` },
        { status },
      );
    }

    return NextResponse.json({
      ok: true,
      accepted: true,
      truckId: res.truck_id,
      unitNo: res.unit_no,
      ts: res.ts,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not save location" },
      { status: 400 },
    );
  }
}
