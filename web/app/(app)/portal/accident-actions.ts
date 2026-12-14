"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { message } from "@/lib/form-values";

/** The database takes the driver, truck and load from the sign-in, never from the phone. */
export async function reportAccident(what: string, hurt: boolean, tow: boolean, place: string, lat: number | null, lon: number | null): Promise<{ ok?: boolean; error?: string }> {
  try {
    await db(async (q) => { await q("select app.report_accident($1, $2, $3, $4, $5, $6)", [what, hurt, tow, place, lat, lon]); }, "portal.view");
  } catch (e) {
    if ((e as { digest?: string }).digest) throw e;
    return { error: message(e) };
  }
  revalidatePath("/safety", "layout");
  return { ok: true };
}
