"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, rethrowNext } from "@/lib/auth";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
const back = (msg: string, err = false): never =>
  redirect(`/admin/website?${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);

export async function saveWebsite(fd: FormData) {
  const slug = s(fd.get("slug")).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "");
  try {
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) {
      throw new Error("URL slug must be 2–49 lowercase letters, numbers, or dashes (e.g. abn-logistics).");
    }
    await db(async (q) => {
      await q(
        `insert into org_sites (slug, headline, about, services, lanes_served, equipment_summary,
                                contact_phone, contact_email, hiring_open, hiring_pitch, announcements, published)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         on conflict (org_id) do update set
           slug = excluded.slug,
           headline = excluded.headline,
           about = excluded.about,
           services = excluded.services,
           lanes_served = excluded.lanes_served,
           equipment_summary = excluded.equipment_summary,
           contact_phone = excluded.contact_phone,
           contact_email = excluded.contact_email,
           hiring_open = excluded.hiring_open,
           hiring_pitch = excluded.hiring_pitch,
           announcements = excluded.announcements,
           published = excluded.published`,
        [
          slug,
          s(fd.get("headline")) || null,
          s(fd.get("about")) || null,
          s(fd.get("services")) || null,
          s(fd.get("lanes_served")) || null,
          s(fd.get("equipment_summary")) || null,
          s(fd.get("contact_phone")) || null,
          s(fd.get("contact_email")) || null,
          fd.get("hiring_open") === "on",
          s(fd.get("hiring_pitch")) || null,
          s(fd.get("announcements")) || null,
          fd.get("published") === "on",
        ],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    const err = e as { code?: string; message?: string };
    back(err.code === "23505" ? "That URL slug is already taken by another company." : (err.message ?? "Could not save."), true);
  }
  revalidatePath("/admin/website");
  revalidatePath("/site");
  revalidatePath(`/site/${slug}`);
  back("Website settings saved.");
}

export async function setInquiryStatus(id: number, status: "new" | "contacted" | "closed") {
  try {
    await db(async (q) => {
      await q("update website_inquiries set status = $2 where id = $1", [id, status]);
    }, "dispatch.edit", "settings.edit");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message.split("\n")[0], true);
  }
  revalidatePath("/admin/website");
  back(`Inquiry marked ${status}.`);
}

export async function setApplicationStatus(id: number, status: "new" | "reviewing" | "declined") {
  try {
    await db(async (q) => {
      await q("update driver_applications set status = $2 where id = $1", [id, status]);
    }, "drivers.edit", "employees.edit");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message.split("\n")[0], true);
  }
  revalidatePath("/admin/website");
  back(`Application marked ${status}.`);
}

export async function hireApplicant(id: number, fd: FormData) {
  const entityId = Number(fd.get("entity_id") ?? 0);
  const role = s(fd.get("role")) === "owner" ? "owner" : "driver";
  let personId = 0;
  try {
    if (!Number.isInteger(entityId) || entityId <= 0) throw new Error("Choose a company (LLC) first.");
    personId = await db(async (q) => {
      const [r] = await q<{ pid: number }>("select app.hire_driver_application($1::bigint, $2::bigint, $3::text) pid", [id, entityId, role]);
      return r.pid;
    }, "drivers.create", "drivers.edit");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message.split("\n")[0], true);
  }
  revalidatePath("/admin/website");
  revalidatePath("/people");
  redirect(`/people/${personId}`);
}
