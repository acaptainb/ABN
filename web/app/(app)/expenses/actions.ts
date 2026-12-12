"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";

const n = (v: FormDataEntryValue | null) => (v == null || v === "" ? null : Number(v));

export async function categorize(txId: number, back: string, fd: FormData) {
  const category = n(fd.get("category_id"));
  if (!category) redirect(`${back}${back.includes("?") ? "&" : "?"}error=Choose+a+category`);
  await db(async (q) => {
    await q(
      `update bank_tx set category_id = $2, truck_id = $3, entity_id = coalesce($4, entity_id), is_personal = $5,
              categorized_by = 'human', rule_id = null, note = coalesce(nullif($6,''), note) where id = $1`,
      [txId, category, n(fd.get("truck_id")), n(fd.get("entity_id")), fd.get("is_personal") === "on", String(fd.get("note") ?? "")],
    );
    const pattern = String(fd.get("rule_pattern") ?? "").trim();
    if (fd.get("save_rule") === "on" && pattern.length >= 3) {
      await q(
        "insert into category_rules (pattern, match_field, category_id, truck_id, is_personal, priority) values ($1,'description',$2,$3,$4,90)",
        [pattern, category, n(fd.get("truck_id")), fd.get("is_personal") === "on"],
      );
      await q("select app.apply_rules()");
    }
  }, "admin", "bookkeeper");
  revalidatePath("/", "layout");
  redirect(back);
}

export async function rerunRules(back: string) {
  const r = await db(async (q) => (await q<{ n: number }>("select app.apply_rules() n"))[0].n, "admin", "bookkeeper");
  revalidatePath("/", "layout");
  redirect(`${back}${back.includes("?") ? "&" : "?"}ran=${r}`);
}
