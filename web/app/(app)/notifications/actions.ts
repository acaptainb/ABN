"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { NOTIFICATION_KINDS } from "@/lib/notifications";

/** Open a notification: mark it read, then go where it points (only inside ABN). */
export async function openNotification(id: number) {
  const link = await db(async (q) => {
    const [n] = await q<{ link: string | null }>("update notifications set read_at = coalesce(read_at, now()) where id = $1 returning link", [id]);
    return n?.link ?? null;
  });
  redirect(link && link.startsWith("/") && !link.startsWith("//") ? link : "/notifications");
}

export async function markAllRead() {
  await db(async (q) => { await q("update notifications set read_at = now() where read_at is null"); });
  revalidatePath("/", "layout");
  redirect("/notifications");
}

export async function savePrefs(fd: FormData) {
  await db(async (q) => {
    for (const kind of Object.keys(NOTIFICATION_KINDS)) {
      const inApp = fd.get(`k_${kind}`) === "on";
      const emailOn = fd.get(`e_${kind}`) === "on";
      const pushOn = fd.get(`p_${kind}`) === "on";
      await q(
        `insert into notification_prefs (kind, in_app, push) values ($1, $2, $3)
         on conflict (user_id, kind) do update set in_app = excluded.in_app, push = excluded.push`,
        [kind, inApp, pushOn],
      );
      await q("select app.set_email_pref($1, $2)", [kind, emailOn]);
    }
  });
  redirect("/notifications?saved=Saved");
}
