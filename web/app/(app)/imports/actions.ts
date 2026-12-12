"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";

/** Soft-void a batch: rows stay for the audit trail but stop counting everywhere. */
export async function voidBatch(id: number, fd: FormData) {
  const reason = String(fd.get("reason") ?? "").trim();
  if (!reason) redirect(`/imports?error=${encodeURIComponent("Give a reason for voiding the batch.")}`);
  await db(async (q, u) => {
    await q("update import_batches set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1 and voided_at is null", [id, u.id, reason]);
  }, "imports.manage");
  revalidatePath("/", "layout");
  redirect("/imports?voided=1");
}
