"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";

/** One-tap Arrived / Left. The database checks the stop is on this driver's load. */
export async function driverStop(stopId: number, which: "arrived" | "departed", lat: number | null, lon: number | null) {
  try {
    await db(async (q) => { await q("select app.driver_stop($1, $2, $3, $4)", [stopId, which, lat, lon]); }, "portal.view");
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0] };
  }
  revalidatePath("/portal");
  return { ok: true };
}

/** A short message to dispatch, saved on the load's history. */
export async function driverNote(loadId: number, fd: FormData) {
  const body = String(fd.get("body") ?? "").trim().slice(0, 1000);
  if (!body) return;
  await db(async (q) => {
    await q("insert into load_events (load_id, kind, body, source) values ($1, 'note', $2, 'driver')", [loadId, body]);
  }, "portal.view");
  revalidatePath("/portal");
}
