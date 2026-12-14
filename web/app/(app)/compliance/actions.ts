"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";

const COLUMN: Record<string, Record<string, string>> = {
  driver: { license: "license_expires", medical_card: "medical_card_expires" },
  truck: { registration: "registration_expires", insurance: "insurance_expires", inspection: "inspection_expires" },
};

/** Copy the expiry date of an uploaded paper to the driver or truck, where dispatch and the assignment check read it. */
export async function applyDocumentDate(subject: "driver" | "truck", id: number, key: string, documentId: number, back: string) {
  const col = COLUMN[subject]?.[key];
  if (!col) throw new Error("unknown paper");
  await db(async (q) => {
    await q(
      `update ${subject === "driver" ? "people" : "trucks"} s set ${col} = d.expires_on from documents d
        where s.id = $1 and d.id = $2 and d.${subject === "driver" ? "person_id" : "truck_id"} = s.id and d.doc_type = $3 and not d.archived and d.expires_on is not null`,
      [id, documentId, key]);
  }, subject === "driver" ? "drivers.edit" : "fleet.edit");
  revalidatePath("/", "layout");
  redirect(back.startsWith("/") && !back.startsWith("//") ? back : "/compliance");
}

/** Which papers the checklist asks for, and for how long each is good. */
export async function saveCompliance(fd: FormData) {
  const error = await db(async (q) => {
    const items = await q<{ key: string; months: number | null }>("select key, months from app.dot_requirements()");
    for (const it of items) {
      const raw = String(fd.get(`months_${it.key}`) ?? "").trim();
      const months = it.months == null || raw === "" ? null : Number(raw);
      if (months != null && (!Number.isInteger(months) || months < 1 || months > 60)) return "Months must be a whole number from 1 to 60.";
      await q(
        `insert into compliance_settings (key, active, months) values ($1, $2, $3)
         on conflict (org_id, key) do update set active = excluded.active, months = excluded.months`,
        [it.key, fd.get(`on_${it.key}`) === "on", months === it.months ? null : months]);
    }
    return null;
  }, "settings.edit", "settings.manage");
  revalidatePath("/", "layout");
  redirect(error ? `/compliance?error=${encodeURIComponent(error)}` : "/compliance?saved=1");
}
