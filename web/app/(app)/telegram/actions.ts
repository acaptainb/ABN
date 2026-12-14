"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { cents, id, message, text } from "@/lib/form-values";
import { runPython } from "@/lib/python";
import type { FormResult } from "@/components/KeepForm";
import { KINDS } from "./kinds";

const EDIT = ["dispatch.edit", "drivers.edit"] as const;
async function attempt(fn: () => Promise<unknown>, ok: string): Promise<FormResult> {
  try { await fn(); } catch (e) {
    if ((e as { digest?: string }).digest) throw e;       // redirect to sign-in
    return { error: message(e) };
  }
  revalidatePath("/telegram");
  return { ok };
}

/** Keep a fact, with whatever the person corrected. Corrections teach the AI (ingest/telegram_brain.py). */
export async function keepFact(factId: number, fd: FormData): Promise<FormResult> {
  return attempt(async () => {
    const kind = text(fd.get("kind")) ?? "", summary = text(fd.get("summary"), 500), amount = text(fd.get("amount")) ? cents(fd.get("amount"), "Amount") : null, truck = id(fd.get("truck_id"));
    if (!KINDS[kind]) throw new Error("Choose what it is.");
    if (!summary) throw new Error("Write one sentence about it.");
    await db(async (q) => {
      // another truck than before: the load found for the old truck no longer fits
      const rows = await q(
        `update telegram_facts f set status = 'approved', kind = $2, summary = $3, amount_cents = nullif($4::bigint, 0), truck_id = $5, load_id = case when f.truck_id is not distinct from $5::bigint then f.load_id end,
                corrected = (f.kind, f.summary, f.amount_cents, f.truck_id) is distinct from ($2::text, $3::text, nullif($4::bigint, 0), $5::bigint)
          where id = $1 and status = 'new' returning id`, [factId, kind, summary, amount, truck]);
      if (!rows.length) throw new Error("Someone already answered this one.");
    }, ...EDIT);
  }, "Kept.");
}

export async function dropFact(factId: number) {
  await db(async (q) => { await q("update telegram_facts set status = 'rejected' where id = $1 and status = 'new'", [factId]); }, ...EDIT);
  revalidatePath("/telegram");
}

/** Who is this Telegram name? After it, their messages are linked to the truck and load of that day. */
export async function saveSender(senderId: number, fd: FormData): Promise<FormResult> {
  let me = 0;
  const r = await attempt(async () => {
    const who = text(fd.get("who")) ?? "", person = who.startsWith("p:") ? id(who.slice(2)) : null, user = who.startsWith("u:") ? id(who.slice(2)) : null;
    if (!person && !user && who !== "ignore") throw new Error("Choose who this is.");
    await db(async (q, u) => {
      me = u.id;
      await q("update telegram_senders set person_id = $2, user_id = $3, ignored = $4, confirmed = true where id = $1", [senderId, person, user, who === "ignore"]);
    }, ...EDIT);
  }, "Saved.");
  // thousands of old messages may change: not while the person waits
  if (me && !(r && r.error)) void runPython(["telegram-link"], me, 600_000).catch(() => {});
  return r;
}

export async function saveWord(fd: FormData): Promise<FormResult> {
  return attempt(async () => {
    const word = text(fd.get("word"), 80), meaning = text(fd.get("meaning"), 200);
    if (!word || !meaning) throw new Error("Write the word and what it means.");
    await db(async (q) => { await q("insert into telegram_words (word, meaning) values ($1, $2) on conflict (org_id, lower(word)) do update set word = excluded.word, meaning = excluded.meaning", [word, meaning]); }, ...EDIT);
  }, "Saved.");
}
export async function removeWord(wordId: number) {
  await db(async (q) => { await q("delete from telegram_words where id = $1", [wordId]); }, ...EDIT);
  revalidatePath("/telegram");
}

export async function setListening(chatId: number, listening: boolean) {
  await db(async (q) => {
    await q("update telegram_chats set listening = $2, disconnected_at = case when $2 then null else now() end where id = $1 and connected_at is not null", [chatId, listening]);
  }, "settings.edit");
  revalidatePath("/telegram");
}
