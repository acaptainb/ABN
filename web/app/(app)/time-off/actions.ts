"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { day, id, message, text } from "@/lib/form-values";
import type { FormResult } from "@/components/KeepForm";

const why = (e: unknown) => {
  const c = (e as { constraint?: string }).constraint;
  return c === "driver_time_off_overlap" ? "Some of these days are already entered for this driver."
    : c === "driver_time_off_check" ? "The last day can’t be before the first day, and at most a year at once." : message(e);
};
async function attempt(fn: () => Promise<unknown>, ok: string): Promise<FormResult> {
  try { await fn(); } catch (e) {
    if ((e as { digest?: string }).digest) throw e;       // redirect to sign-in
    return { error: why(e) };
  }
  revalidatePath("/", "layout");
  return { ok };
}

/** Entered by the office: approved at once. */
export async function addTimeOff(fd: FormData) {
  return attempt(async () => {
    const person = id(fd.get("person_id")), from = day(fd.get("from_on"), "First day"), to = day(fd.get("to_on"), "Last day") ?? from;
    if (!person) throw new Error("Choose the driver.");
    if (!from) throw new Error("Choose the first day.");
    await db(async (q) => { await q("insert into driver_time_off (person_id, from_on, to_on, kind, note, status) values ($1, $2, $3, $4, $5, 'approved')", [person, from, to, text(fd.get("kind")) ?? "home", text(fd.get("note"), 500)]); }, "dispatch.edit", "drivers.edit");
  }, "Saved. The driver has been told.");
}
export async function answerTimeOff(requestId: number, status: "approved" | "declined" | "cancelled", fd: FormData) {
  if (!["approved", "declined", "cancelled"].includes(status)) return;
  await db(async (q) => { await q("update driver_time_off set status = $2, answer = coalesce($3, answer) where id = $1 and status in ('requested','approved')", [requestId, status, text(fd.get("answer"), 500)]); }, "dispatch.edit", "drivers.edit");
  revalidatePath("/", "layout");
}

/** From the driver's phone */
export async function askTimeOff(fd: FormData) {
  return attempt(async () => {
    const from = day(fd.get("from_on"), "First day"), to = day(fd.get("to_on"), "Last day") ?? from;
    await db(async (q) => { await q("select app.request_time_off($1, $2, 'home', $3)", [from, to, text(fd.get("note"), 500)]); }, "portal.view");
  }, "Sent to the office.");
}
export async function cancelMyTimeOff(requestId: number) {
  await attempt(() => db(async (q) => { await q("select app.cancel_time_off($1)", [requestId]); }, "portal.view"), "");
}
