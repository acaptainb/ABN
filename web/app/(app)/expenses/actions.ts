"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";

const n = (v: FormDataEntryValue | null) => (v == null || v === "" ? null : Number(v));

export async function categorize(txId: number, back: string, fd: FormData) {
  const safeBack = back.startsWith("/") && !back.startsWith("//") ? back : "/expenses";
  const category = n(fd.get("category_id"));
  if (!category) redirect(`${safeBack}${safeBack.includes("?") ? "&" : "?"}error=Choose+a+category`);
  try {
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
    }, "finance.edit");
  } catch (e) {
    rethrowNext(e);
    redirect(`${safeBack}${safeBack.includes("?") ? "&" : "?"}error=${encodeURIComponent((e as Error).message.split("\n")[0])}`);
  }
  revalidatePath("/", "layout");
  redirect(safeBack);
}

export async function rerunRules(back: string) {
  const r = await db(async (q) => (await q<{ n: number }>("select app.apply_rules() n"))[0].n, "finance.edit");
  revalidatePath("/", "layout");
  redirect(`${back}${back.includes("?") ? "&" : "?"}ran=${r}`);
}

export type SplitInput = {
  amount_cents: number;
  category_id: number | null;
  entity_id: number | null;
  truck_id: number | null;
  note: string | null;
};

/** Atomically replace all split parts for a bank transaction (checked at commit by bank_tx_splits_total). */
export async function saveBankSplits(txId: number, parts: SplitInput[]): Promise<{ error?: string }> {
  try {
    await db(async (q) => {
      await q("delete from bank_tx_splits where bank_tx_id = $1", [txId]);
      for (const p of parts) {
        if (!p.amount_cents) throw new Error("Each split line needs a non-zero amount.");
        await q(
          `insert into bank_tx_splits (bank_tx_id, amount_cents, category_id, entity_id, truck_id, note)
           values ($1, $2, $3, $4, $5, $6)`,
          [txId, p.amount_cents, p.category_id, p.entity_id, p.truck_id, p.note || null],
        );
      }
      if (parts.length > 0) {
        await q("update bank_tx set categorized_by = 'human' where id = $1", [txId]);
      }
    }, "finance.edit");
    revalidatePath("/expenses");
    revalidatePath("/", "layout");
    return {};
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0] };
  }
}
