"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";

export async function addLedgerEntry(personId: number, fd: FormData) {
  const type = String(fd.get("type"));
  const amount = String(fd.get("amount") ?? "").replace(/[$,\s]/g, "");
  const note = String(fd.get("note") ?? "").trim();
  const ts = String(fd.get("ts") ?? "");
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || !ts) redirect(`/people/${personId}?tab=ledger&error=Enter+a+date+and+a+dollar+amount`);
  const [w, fr = ""] = amount.split(".");
  let cents = Number(w) * 100 + Number((fr + "00").slice(0, 2));
  // + means the person owes the company (deposit owed back, advance); − means the company owes them
  if (type === "repayment") cents = -cents;
  if (type === "adjustment" && fd.get("direction") === "company_owes") cents = -cents;
  try {
    await db(async (q) => {
      await q("insert into person_ledger (person_id, ts, type, amount_cents, note) values ($1,$2,$3,$4,$5)", [personId, ts, type, cents, note || null]);
    }, "settlements.edit");
  } catch (e) {
    rethrowNext(e);
    redirect(`/people/${personId}?tab=ledger&error=${encodeURIComponent((e as Error).message.split("\n")[0])}`);
  }
  revalidatePath(`/people/${personId}`);
  redirect(`/people/${personId}?tab=ledger&saved=1`);
}

export async function createPersonTelegramCode(personId: number) {
  try {
    const r = await db(async (q) => {
      const [row] = await q<{ code: string; expires_at: Date }>("select code, expires_at from app.create_telegram_code($1)", [personId]);
      return row;
    }, "drivers.edit", "employees.edit");
    return { code: r.code, expires_at: r.expires_at.toISOString() };
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0] };
  }
}

export async function unlinkPersonTelegram(personId: number, linkId: number) {
  try {
    await db(async (q) => {
      const [r] = await q<{ ok: boolean }>("select app.unlink_telegram($1) ok", [linkId]);
      if (!r?.ok) throw new Error("Telegram link not found or not allowed");
    }, "drivers.edit", "employees.edit");
    revalidatePath(`/people/${personId}`);
    return {};
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0] };
  }
}
