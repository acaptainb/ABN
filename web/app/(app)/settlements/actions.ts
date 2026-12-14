"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext, type Perm } from "@/lib/auth";
import { runPython } from "@/lib/python";

const toCents = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
};
const back = (id: number, msg?: string, err = false) => redirect(`/settlements/${id}${msg ? `?${err ? "error" : "saved"}=${encodeURIComponent(msg)}` : ""}`);

async function change(id: number, fn: Parameters<typeof db>[0], ...perms: Perm[]) {
  try {
    await db(fn, ...(perms.length ? perms : (["settlements.edit"] as Perm[])));
  } catch (e) {
    rethrowNext(e);
    back(id, (e as Error).message, true);
  }
  revalidatePath(`/settlements/${id}`);
}

export async function newRun(fd: FormData) {
  const entity = String(fd.get("entity_id") ?? ""), start = String(fd.get("start") ?? ""), end = String(fd.get("end") ?? "");
  if (!entity || !start || !end || end < start) redirect("/settlements?error=" + encodeURIComponent("Pick a company and a valid pay period."));
  const r = await db(async (_q, u) => runPython(["settlements", "--entity-id", entity, "--start", start, "--end", end], u.id), "settlements.create", "settlements.edit");
  revalidatePath("/settlements");
  if (!r.ok) redirect("/settlements?error=" + encodeURIComponent(r.error ?? "failed"));
  const j = r.json as { created: number; skipped: { person: string; reason: string }[] };
  redirect(`/settlements?saved=${encodeURIComponent(`${j.created} draft(s) created${j.skipped.length ? `; skipped: ${j.skipped.map((s) => `${s.person} (${s.reason})`).join(", ")}` : ""}`)}`);
}

export async function setLine(id: number, lineId: number, state: "confirmed" | "waived", fd: FormData) {
  const reason = String(fd.get("reason") ?? "").trim();
  if (state === "waived" && !reason) back(id, "Give a reason to waive a deduction.", true);
  await change(id, async (q) => {
    await q("update settlement_lines set confirm_state = $2, note = case when $2 = 'waived' then 'Waived: ' || $3 else note end where id = $1 and settlement_id = $4", [lineId, state, reason, id]);
    await q("select app.recalc_settlement($1)", [id]);
  });
  back(id);
}

export async function addLine(id: number, fd: FormData) {
  const type = fd.get("type") === "addition" ? "addition" : "deduction";
  const label = String(fd.get("label") ?? "").trim();
  const cents = toCents(fd.get("amount"));
  if (!label || cents == null) back(id, "Enter a label and a dollar amount.", true);
  await change(id, async (q) => {
    await q("insert into settlement_lines (settlement_id, type, label, amount_cents, confirm_state, note) values ($1,$2,$3,$4,$5,$6)",
      [id, type, label, cents, type === "deduction" ? "confirmed" : null, String(fd.get("note") ?? "") || null]);
    await q("select app.recalc_settlement($1)", [id]);
  });
  back(id);
}

export async function removeLine(id: number, lineId: number) {
  await change(id, async (q) => {
    await q("delete from settlement_lines where id = $1 and settlement_id = $2 and type <> 'load' and recurring_cost_id is null", [lineId, id]);
    await q("delete from person_ledger where settlement_id = $1 and note like 'line:' || $2 || '%'", [id, lineId]);
    await q("select app.recalc_settlement($1)", [id]);
  });
  back(id);
}

export async function applyRepayment(id: number, fd: FormData) {
  const cents = toCents(fd.get("amount"));
  if (!cents) back(id, "Enter the repayment amount.", true);
  await change(id, async (q) => {
    const [s] = await q<{ person_id: number; period_end: string }>("select person_id, period_end from settlements where id = $1", [id]);
    const [l] = await q<{ id: number }>(
      "insert into settlement_lines (settlement_id, type, label, amount_cents, confirm_state) values ($1,'deduction','Repayment of advance/deposit',$2,'confirmed') returning id", [id, cents]);
    await q("insert into person_ledger (person_id, ts, type, amount_cents, settlement_id, note) values ($1,$2,'repayment',$3,$4,$5)",
      [s.person_id, s.period_end, -cents!, id, `line:${l.id} deducted on settlement #${id}`]);
    await q("select app.recalc_settlement($1)", [id]);
  });
  back(id);
}

export async function setStatus(id: number, status: "reviewed" | "approved" | "paid" | "void", fd: FormData) {
  await change(id, async (q, u) => {
    if (status === "reviewed") {
      const [p] = await q<{ n: number }>("select count(*)::int n from settlement_lines where settlement_id = $1 and confirm_state = 'pending'", [id]);
      if (p.n) throw new Error(`Confirm or waive all ${p.n} pending deduction(s) first.`);
      await q("update settlements set status = 'reviewed', reviewed_by = $2 where id = $1 and status = 'draft'", [id, u.id]);
    } else if (status === "approved") {
      await q("update settlements set status = 'approved' where id = $1", [id]);
    } else if (status === "paid") {
      const date = String(fd.get("paid_at") ?? ""), method = String(fd.get("paid_method") ?? "").trim();
      if (!date || !method) throw new Error("Enter the payment date and method.");
      await q("update settlements set status = 'paid', paid_at = $2, paid_method = $3 where id = $1 and status = 'approved'", [id, date, method]);
    } else {
      const reason = String(fd.get("void_reason") ?? "").trim();
      if (!reason) throw new Error("Give a reason to void.");
      await q("update settlements set status = 'void', void_reason = $2 where id = $1", [id, reason]);
      await q("delete from person_ledger where settlement_id = $1 and type = 'repayment'", [id]);
    }
  }, ...((status === "approved" ? ["settlements.approve"] : ["settlements.edit"]) as Perm[]));
  revalidatePath("/settlements");
  back(id, status === "void" ? "Voided. Run the period again to issue a corrected settlement." : `Marked ${status}.`);
}
