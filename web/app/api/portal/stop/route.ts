import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

/** Driver stop tap endpoint (supports replay from the /portal IndexedDB offline outbox). */
export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "portal.view") || !u.personId) {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  const stopId = Number(body?.stopId);
  const which = body?.which === "arrived" || body?.which === "departed" ? body.which : null;
  const lat = body?.lat == null ? null : Number(body.lat);
  const lon = body?.lon == null ? null : Number(body.lon);
  if (!stopId || !which) {
    return NextResponse.json({ error: "Invalid stop event." }, { status: 400 });
  }
  try {
    await withUser(u.id, async (q) => {
      await q("select app.driver_stop($1, $2, $3, $4)", [
        stopId,
        which,
        Number.isFinite(lat) ? lat : null,
        Number.isFinite(lon) ? lon : null,
      ]);
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.split("\n")[0] }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
