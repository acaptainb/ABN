"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, rethrowNext } from "@/lib/auth";

export async function savePreferences(fd: FormData) {
  const tz = String(fd.get("timezone") ?? "America/Chicago").trim();
  const payDays = Math.min(31, Math.max(1, Number(fd.get("pay_period_days") || 7)));
  const payDow = String(fd.get("pay_period_start_dow") ?? "monday").trim().toLowerCase();
  const overhead = fd.get("overhead_method") === "equal" ? "equal" : "miles";
  const geofenceMi = Math.min(5, Math.max(0.05, Number(fd.get("geofence_miles") || 0.5)));
  const dwellMin = Math.min(60, Math.max(1, Number(fd.get("dwell_minutes") || 3)));
  const detHours = Math.min(24, Math.max(0.5, Number(fd.get("detention_free_hours") || 2)));
  const notMovingMin = Math.min(240, Math.max(10, Number(fd.get("not_moving_minutes") || 45)));
  const gpsSilentMin = Math.min(240, Math.max(5, Number(fd.get("gps_silent_minutes") || 30)));
  const reportsHour = Math.min(23, Math.max(0, Math.round(Number(fd.get("reports_hour") ?? 7))));
  const appUrl = String(fd.get("app_url") ?? "").trim().replace(/\/+$/, "");

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    redirect("/admin/preferences?error=Invalid+time+zone");
  }
  if (appUrl && !/^https?:\/\/\S+$/i.test(appUrl)) {
    redirect("/admin/preferences?error=App+URL+must+start+with+https://+or+http://");
  }

  const pairs: [string, unknown][] = [
    ["timezone", tz],
    ["pay_period_days", payDays],
    ["pay_period_start_dow", payDow],
    ["overhead_method", overhead],
    ["geofence_miles", geofenceMi],
    ["dwell_minutes", dwellMin],
    ["detention_free_hours", detHours],
    ["not_moving_minutes", notMovingMin],
    ["gps_silent_minutes", gpsSilentMin],
    ["reports_hour", reportsHour],
    ["report_off:ops_daily", fd.get("report_ops_daily") !== "on"],
    ["report_off:week_money", fd.get("report_week_money") !== "on"],
    ["report_off:month_close", fd.get("report_month_close") !== "on"],
    ["report_off:ifta", fd.get("report_ifta") !== "on"],
    ["pod_reminders", fd.get("pod_reminders") === "on" ? 1 : 0],
    ...(appUrl ? [["app_url", appUrl] as [string, unknown]] : []),
  ];

  try {
    await db(async (q) => {
      for (const [k, v] of pairs) {
        await q(
          `insert into settings (key, value) values ($1, $2::jsonb)
           on conflict (org_id, key) do update set value = excluded.value, updated_at = now()`,
          [k, JSON.stringify(v)],
        );
      }
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    redirect(`/admin/preferences?error=${encodeURIComponent((e as Error).message)}`);
  }

  revalidatePath("/", "layout");
  revalidatePath("/admin/preferences");
  redirect("/admin/preferences?saved=Preferences+saved");
}
