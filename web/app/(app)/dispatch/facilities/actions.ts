"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/auth";

export async function saveFacilityPin(fd: FormData) {
  const id = Number(fd.get("id"));
  const lat = Number(fd.get("lat"));
  const lon = Number(fd.get("lon"));
  const radiusMi = Number(fd.get("radius_mi") || 0.5);
  const notes = String(fd.get("notes") ?? "").trim() || null;
  const confirmed = fd.get("confirmed") === "on" || fd.get("confirm") === "1";

  if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    redirect("/dispatch/facilities?error=Invalid+coordinates");
  }
  const safeRadius = Math.min(5, Math.max(0.05, Number.isFinite(radiusMi) ? radiusMi : 0.5));

  await db(async (q) => {
    await q(
      `update facilities
          set lat = $2, lon = $3, radius_mi = $4, notes = $5,
              confirmed = $6, located_by = 'pin', updated_at = now()
        where id = $1`,
      [id, lat, lon, safeRadius, notes, confirmed],
    );
    await q(
      `update load_stops set lat = $2, lon = $3, geocode = 'found'
        where facility_id = $1 and arrived_at is null and lat is null`,
      [id, lat, lon],
    );
  }, "dispatch.edit");

  revalidatePath("/dispatch/facilities");
  revalidatePath("/map");
  redirect(`/dispatch/facilities?id=${id}&saved=1`);
}
