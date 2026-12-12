"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";

export async function dismissInsight(id: number, fd: FormData) {
  const note = String(fd.get("note") ?? "").trim().slice(0, 500);
  await db(async (q, u) => {
    await q("update insights set status = 'dismissed', note = nullif($2, ''), closed_by = $3, closed_at = now() where id = $1", [id, note, u.id]);
  }, "dashboard.view", "reports.view", "finance.edit");
  revalidatePath("/insights");
  redirect("/insights?saved=Dismissed");
}

export async function reopenInsight(id: number) {
  await db(async (q) => { await q("update insights set status = 'open', closed_by = null, closed_at = null where id = $1", [id]); }, "dashboard.view", "reports.view");
  revalidatePath("/insights");
  redirect("/insights?show=closed");
}
