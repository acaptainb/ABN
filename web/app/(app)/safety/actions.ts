"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { cents, day, id, localTime, message, on, state, text, whole } from "@/lib/form-values";
import type { FormResult } from "@/components/KeepForm";

const WRITE = ["drivers.edit", "fleet.edit"] as const;
const CHECKS: Record<string, string> = {
  accidents_occurred_at_check: "The accident can't be in the future.",
  accidents_check: "Someone was treated away from the scene, so there is at least one injury.",
  accidents_check1: "The alcohol test can't be before the accident.",
  accidents_check2: "The drug test can't be before the accident.",
  roadside_inspections_inspected_on_check: "The inspection can't be in the future.",
  roadside_inspections_check: "The repairs can't be certified before the inspection.",
  roadside_inspections_check1: "Choose the truck or the driver.",
  roadside_inspections_report: "That report number is already entered for this state.",
};
const why = (e: unknown) => CHECKS[(e as { constraint?: string }).constraint ?? ""] ?? message(e);

export async function saveAccident(accidentId: number | null, fd: FormData): Promise<FormResult> {
  let saved = accidentId;
  try {
    const cited = text(fd.get("driver_cited"));
    const ref = text(fd.get("load_ref"), 80);
    const v: Record<string, unknown> = {
      occurred_at: localTime(fd.get("occurred_at"), "When"), place: text(fd.get("place"), 300), city: text(fd.get("city"), 100), state: state(fd.get("state")),
      truck_id: id(fd.get("truck_id")), person_id: id(fd.get("person_id")), trailer: text(fd.get("trailer"), 60), description: text(fd.get("description")),
      fatalities: whole(fd.get("fatalities"), "Deaths"), injuries: whole(fd.get("injuries"), "Injured"), medical_away: on(fd.get("medical_away")), tow_away: on(fd.get("tow_away")),
      hazmat_released: on(fd.get("hazmat_released")), driver_cited: cited === "yes" ? true : cited === "no" ? false : null,
      other_party: text(fd.get("other_party"), 1000), police_report: text(fd.get("police_report"), 100),
      alcohol_test_at: localTime(fd.get("alcohol_test_at"), "Alcohol test"), drug_test_at: localTime(fd.get("drug_test_at"), "Drug test"), test_note: text(fd.get("test_note"), 1000),
      preventable: text(fd.get("preventable")) ?? "undecided", claim_number: text(fd.get("claim_number"), 100), claim_status: text(fd.get("claim_status")) ?? "none",
      our_cost_cents: cents(fd.get("our_cost"), "Our cost"), notes: text(fd.get("notes")),
    };
    if (!v.occurred_at) throw new Error("When did it happen?");
    if (!v.description) throw new Error("Write what happened.");
    if (!v.truck_id && !v.person_id) throw new Error("Choose the truck or the driver.");
    saved = await db(async (q) => {
      if (ref) {
        const loads = await q<{ id: number }>("select id from valid_loads where load_number = $1 or trip_id = $1 order by pu_date desc limit 2", [ref]);
        if (loads.length !== 1) throw new Error(loads.length ? `Two loads have the number ${ref}. Leave it empty.` : `No load with the number ${ref}.`);
        v.load_id = loads[0].id;
      } else v.load_id = null;
      const cols = Object.keys(v), val = (c: string, i: number) => (["occurred_at", "alcohol_test_at", "drug_test_at"].includes(c) ? `$${i + 1}::timestamp at time zone app.org_tz()` : `$${i + 1}`);
      const rows = accidentId
        ? await q<{ id: number }>(`update accidents set ${cols.map((c, i) => `${c} = ${val(c, i)}`).join(", ")} where id = $${cols.length + 1} and void_reason is null returning id`, [...Object.values(v), accidentId])
        : await q<{ id: number }>(`insert into accidents (${cols.join(", ")}) values (${cols.map(val).join(", ")}) returning id`, Object.values(v));
      if (!rows.length) throw new Error("Not saved: the record was removed, or your role can't change it.");
      return rows[0].id;
    }, ...WRITE, ...(accidentId ? [] : ["dispatch.edit" as const]));
  } catch (e) {
    if ((e as { digest?: string }).digest) throw e;
    return { error: why(e) };
  }
  revalidatePath("/safety", "layout");
  if (!accidentId) redirect(`/safety/accidents/${saved}`);
  return { ok: "Saved." };
}

export async function saveInspection(inspectionId: number | null, fd: FormData): Promise<FormResult> {
  let saved = inspectionId;
  try {
    const level = text(fd.get("level"));
    const v: Record<string, unknown> = {
      inspected_on: day(fd.get("inspected_on"), "Date"), report_number: text(fd.get("report_number"), 60), level: level ? whole(level, "Level") : null, place: text(fd.get("place"), 300),
      state: state(fd.get("state")), truck_id: id(fd.get("truck_id")), person_id: id(fd.get("person_id")), trailer: text(fd.get("trailer"), 60),
      certified_on: day(fd.get("certified_on"), "Certified on"), notes: text(fd.get("notes")),
    };
    if (!v.inspected_on) throw new Error("When was the inspection?");
    if (!v.state) throw new Error("Which state?");
    saved = await db(async (q) => {
      const cols = Object.keys(v);
      const rows = inspectionId
        ? await q<{ id: number }>(`update roadside_inspections set ${cols.map((c, i) => `${c} = $${i + 1}`).join(", ")} where id = $${cols.length + 1} and void_reason is null returning id`, [...Object.values(v), inspectionId])
        : await q<{ id: number }>(`insert into roadside_inspections (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(v));
      if (!rows.length) throw new Error("Not saved: the record was removed, or your role can't change it.");
      return rows[0].id;
    }, ...WRITE);
  } catch (e) {
    if ((e as { digest?: string }).digest) throw e;
    return { error: why(e) };
  }
  revalidatePath("/safety", "layout");
  if (!inspectionId) redirect(`/safety/inspections/${saved}`);
  return { ok: "Saved." };
}

export async function addViolation(inspectionId: number, fd: FormData): Promise<FormResult> {
  try {
    const description = text(fd.get("description"), 500);
    if (!description) throw new Error("Describe the violation, as on the report.");
    await db(async (q) => {
      await q("insert into inspection_violations (inspection_id, code, description, area, out_of_service) values ($1, $2, $3, $4, $5)",
        [inspectionId, text(fd.get("code"), 40), description, text(fd.get("area")) ?? "vehicle", on(fd.get("out_of_service"))]);
    }, ...WRITE);
  } catch (e) {
    if ((e as { digest?: string }).digest) throw e;
    return { error: why(e) };
  }
  revalidatePath("/safety", "layout");
  return { ok: "Added." };
}

export async function setChallenge(violationId: number, fd: FormData) {
  await db(async (q) => { await q("update inspection_violations set challenge = $2 where id = $1", [violationId, text(fd.get("challenge")) ?? "none"]); }, ...WRITE);
  revalidatePath("/safety", "layout");
}

export async function removeViolation(violationId: number) {
  await db(async (q) => { await q("delete from inspection_violations where id = $1", [violationId]); }, ...WRITE);
  revalidatePath("/safety", "layout");
}

/** A record entered by mistake: it stays in the database with the reason, and leaves every list and count. */
export async function voidRecord(kind: "accident" | "inspection", recordId: number, fd: FormData): Promise<FormResult> {
  try {
    const reason = text(fd.get("reason"), 500);
    if (!reason || reason.length < 5) throw new Error("Write the reason.");
    const table = kind === "accident" ? "accidents" : "roadside_inspections";
    await db(async (q) => { await q(`update ${table} set void_reason = $2 where id = $1 and void_reason is null`, [recordId, reason]); }, ...WRITE);
  } catch (e) {
    if ((e as { digest?: string }).digest) throw e;
    return { error: why(e) };
  }
  revalidatePath("/safety", "layout");
  redirect(`/safety?tab=${kind}s`);
}
