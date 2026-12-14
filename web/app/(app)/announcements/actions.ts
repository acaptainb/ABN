"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { day, id, message, on, text } from "@/lib/form-values";
import type { FormResult } from "@/components/KeepForm";

const SEND = ["employees.edit", "drivers.edit", "settings.edit"] as const;

export async function sendAnnouncement(fd: FormData): Promise<FormResult> {
  let sent: number;
  try {
    const title = text(fd.get("title"), 200), body = text(fd.get("body"), 3000), to = text(fd.get("audience")) ?? "";
    if (!title || !body) throw new Error("Write a title and the message.");
    // "drivers:3" = the drivers of company 3
    const [audience, company] = to.split(":");
    if (!["everyone", "drivers", "office"].includes(audience)) throw new Error("Who is it for?");
    sent = await db(async (q) => (await q<{ id: number }>(
      "insert into announcements (title, body, audience, entity_id, needs_confirm, expires_on) values ($1, $2, $3, $4, $5, $6) returning id",
      [title, body, audience, id(company ?? null), on(fd.get("needs_confirm")), day(fd.get("expires_on"), "Show until")]))[0].id, ...SEND);
  } catch (e) {
    if ((e as { digest?: string }).digest) throw e;
    return { error: message(e) };
  }
  revalidatePath("/", "layout");
  redirect(`/announcements?open=${sent}`);
}

export async function withdrawAnnouncement(announcementId: number) {
  await db(async (q) => { await q("update announcements set withdrawn_at = now() where id = $1 and withdrawn_at is null", [announcementId]); }, ...SEND);
  revalidatePath("/", "layout");
}

/** "I read it", from the portal or the announcements page. Only someone it was sent to can confirm. */
export async function confirmAnnouncement(announcementId: number) {
  await db(async (q) => { await q("select app.confirm_announcement($1)", [announcementId]); });
  revalidatePath("/", "layout");
}
