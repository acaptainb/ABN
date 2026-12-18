import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const intOrNull = (v: unknown): number | null => {
  const n = numOrNull(v);
  return n == null ? null : Math.round(n);
};

/** Driver structured check-ins (pickup info, road/stop/delivery check-call, empty status, daily odometer/issue). */
export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "portal.view") || !u.personId) {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const kind = String(body.kind ?? "");
  try {
    let serviceRecordId: number | null = null;
    await withUser(u.id, async (q) => {
      if (kind === "pickup") {
        const loadId = intOrNull(body.loadId);
        await q("select app.driver_pickup_info($1, $2, $3, $4, $5, $6)", [
          loadId,
          body.trailer ? String(body.trailer) : null,
          body.seal ? String(body.seal) : null,
          intOrNull(body.pieces),
          numOrNull(body.weight),
          intOrNull(body.reeferTemp),
        ]);
      } else if (kind === "check_call") {
        const loadId = intOrNull(body.loadId);
        const stopId = intOrNull(body.stopId);
        await q("select app.driver_check_call($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
          loadId,
          stopId,
          body.roadState ? String(body.roadState) : null,
          intOrNull(body.lateMin),
          body.reason ? String(body.reason) : null,
          body.stopStage ? String(body.stopStage) : null,
          body.dockDoor ? String(body.dockDoor) : null,
          body.damageNote ? String(body.damageNote) : null,
          intOrNull(body.lumperCents),
        ]);
      } else if (kind === "empty") {
        await q("select app.driver_empty_status($1, $2, $3)", [
          Boolean(body.ready),
          numOrNull(body.hoursLeft),
          body.nextArea ? String(body.nextArea) : null,
        ]);
      } else if (kind === "daily") {
        const [r] = await q<{ id: number }>("select app.driver_daily_report($1, $2, $3, $4) id", [
          numOrNull(body.odometer),
          body.problemTitle ? String(body.problemTitle) : null,
          body.problemNotes ? String(body.problemNotes) : null,
          intOrNull(body.documentId),
        ]);
        serviceRecordId = r?.id ?? null;
      } else {
        throw new Error("Unknown check-in type");
      }
    });
    return NextResponse.json({ ok: true, serviceRecordId });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.split("\n")[0] }, { status: 400 });
  }
}
