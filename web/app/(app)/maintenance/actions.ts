"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
const n = (v: FormDataEntryValue | null) => (s(v) === "" ? null : Number(s(v).replace(/,/g, "")));
const d = (v: FormDataEntryValue | null) => (/^\d{4}-\d{2}-\d{2}$/.test(s(v)) ? s(v) : null);
function cents(v: FormDataEntryValue | null): number {
  const m = s(v).replace(/[$,\s]/g, "");
  if (!m) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(m)) throw new Error("Cost must be a dollar amount like 450.00");
  const [w, f = ""] = m.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
}
const back = (msg: string, err = false, truck?: number | null): never => {
  const qs = new URLSearchParams({ [err ? "error" : "saved"]: msg });
  if (truck) qs.set("truck", String(truck));
  redirect(`/maintenance?${qs}`);
};

export async function copyExternalToAbn(fd: FormData) {
  const truckFilter = n(fd.get("truck_filter"));
  try {
    const extId = n(fd.get("external_id"));
    const title = s(fd.get("title"));
    if (!extId) throw new Error("Missing Samsara item.");
    if (!title) throw new Error("Describe the work (e.g. Oil change, Brake repair).");
    const done = fd.get("done") === "on";
    const openedOn = d(fd.get("opened_on"));
    const closedOn = done ? (d(fd.get("closed_on")) ?? openedOn ?? new Date().toISOString().slice(0, 10)) : null;

    const createdTruckId = await db(async (q) => {
      const [ext] = await q<{ id: number; truck_id: number | null; copied_to: number | null }>(
        "select id, truck_id, copied_to from external_maintenance where id = $1 for update",
        [extId],
      );
      if (!ext) throw new Error("Samsara record not found.");
      if (ext.copied_to != null) throw new Error("Already added to ABN.");
      if (ext.truck_id == null) throw new Error("Match this vehicle to an ABN truck first.");

      const [rec] = await q<{ id: number }>(
        `insert into service_records (truck_id, plan_id, kind, title, opened_on, closed_on, odometer, shop_id, cost_cents, out_of_service, notes)
         values ($1,$2,$3,$4,coalesce($5::date, current_date),$6,$7,$8,$9,$10,$11)
         returning id`,
        [
          ext.truck_id,
          n(fd.get("plan_id")),
          s(fd.get("kind")) || "repair",
          title,
          openedOn,
          closedOn,
          n(fd.get("odometer")),
          n(fd.get("shop_id")),
          cents(fd.get("cost")),
          !done && fd.get("out_of_service") === "on",
          s(fd.get("notes")) || null,
        ],
      );
      const [linked] = await q<{ id: number }>(
        "update external_maintenance set copied_to = $1 where id = $2 and copied_to is null returning id",
        [rec.id, ext.id],
      );
      if (!linked) throw new Error("Already added to ABN.");
      return ext.truck_id;
    }, "maintenance.edit");
    revalidatePath(`/trucks/${createdTruckId}`);
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true, truckFilter);
  }
  revalidatePath("/maintenance");
  back("Added to ABN service records.", false, truckFilter);
}

export async function addPlan(fd: FormData) {
  try {
    const miles = n(fd.get("every_miles")), days = n(fd.get("every_days"));
    if (!miles && !days) throw new Error("Set every how many miles and/or days.");
    await db(async (q) => {
      await q(`insert into maintenance_plans (truck_id, kind, title, every_miles, every_days, last_done_on, last_done_miles, notes)
               values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [n(fd.get("truck_id")), s(fd.get("kind")) || "other", s(fd.get("title")) || "Service", miles, days, d(fd.get("last_done_on")), n(fd.get("last_done_miles")), s(fd.get("notes")) || null]);
    }, "maintenance.create", "maintenance.edit");
  } catch (e) { rethrowNext(e); back((e as Error).message, true); }
  revalidatePath("/maintenance");
  back("Schedule added.");
}

export async function stopPlan(id: number) {
  await db(async (q) => { await q("update maintenance_plans set active = false where id = $1", [id]); }, "maintenance.edit");
  revalidatePath("/maintenance");
  back("Schedule turned off.");
}

export async function openService(fd: FormData) {
  try {
    const title = s(fd.get("title"));
    if (!title) throw new Error("Describe the work (e.g. Oil change, Brake repair).");
    await db(async (q) => {
      await q(`insert into service_records (truck_id, plan_id, kind, title, opened_on, closed_on, odometer, shop_id, cost_cents, out_of_service, notes)
               values ($1,$2,$3,$4,coalesce($5::date, current_date),$6,$7,$8,$9,$10,$11)`,
        [n(fd.get("truck_id")), n(fd.get("plan_id")), s(fd.get("kind")) || "repair", title, d(fd.get("opened_on")),
         fd.get("done") === "on" ? (d(fd.get("opened_on")) ?? new Date().toISOString().slice(0, 10)) : null,
         n(fd.get("odometer")), n(fd.get("shop_id")), cents(fd.get("cost")), fd.get("out_of_service") === "on", s(fd.get("notes")) || null]);
    }, "maintenance.create", "maintenance.edit");
  } catch (e) { rethrowNext(e); back((e as Error).message, true); }
  revalidatePath("/maintenance");
  back("Service recorded.");
}

export async function closeService(id: number, fd: FormData) {
  try {
    await db(async (q) => {
      await q(`update service_records set closed_on = coalesce($2::date, current_date), cost_cents = case when $3::bigint > 0 then $3 else cost_cents end,
                      odometer = coalesce($4, odometer) where id = $1 and closed_on is null`,
        [id, d(fd.get("closed_on")), cents(fd.get("cost")), n(fd.get("odometer"))]);
    }, "maintenance.edit");
  } catch (e) { rethrowNext(e); back((e as Error).message, true); }
  revalidatePath("/maintenance");
  back("Service closed — truck available again if nothing else is open.");
}

export async function addShop(fd: FormData) {
  try {
    if (!s(fd.get("name"))) throw new Error("Shop name?");
    await db(async (q) => {
      await q("insert into shops (name, phone, city, state) values ($1,$2,$3,$4)", [s(fd.get("name")), s(fd.get("phone")) || null, s(fd.get("city")) || null, s(fd.get("state")).toUpperCase().slice(0, 2) || null]);
    }, "maintenance.create", "maintenance.edit");
  } catch (e) { rethrowNext(e); back((e as { code?: string }).code === "23505" ? "That shop already exists." : (e as Error).message, true); }
  revalidatePath("/maintenance");
  back("Shop added.");
}
