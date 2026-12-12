"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";

export async function resolveNow() {
  const r = await db(async (q) => (await q<{ r: { fuel: number } }>("select app.resolve_all() r"))[0].r, "imports.create", "fleet.edit");
  revalidatePath("/", "layout");
  redirect(`/fuel?resolved=${r.fuel}`);
}
