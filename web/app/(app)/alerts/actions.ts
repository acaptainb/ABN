"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { runPython } from "@/lib/python";

export async function addNote(alertId: number, fd: FormData) {
  const body = String(fd.get("body") ?? "").trim();
  if (body) await db(async (q) => { await q("insert into alert_notes (alert_id, body) values ($1, $2)", [alertId, body]); }, "alerts.edit", "alerts.approve");
  revalidatePath(`/alerts/${alertId}`);
  redirect(`/alerts/${alertId}`);
}

export async function closeAlert(alertId: number, fd: FormData) {
  const status = String(fd.get("status"));
  const note = String(fd.get("note") ?? "").trim();
  if (!["explained", "confirmed", "open"].includes(status)) throw new Error("bad status");
  if (status !== "open" && !note) redirect(`/alerts/${alertId}?error=${encodeURIComponent("A note is required to close an alert.")}`);
  const ledger = String(fd.get("ledger_amount") ?? "").replace(/[$,\s]/g, "");
  try {
    await db(async (q) => {
      await q("update alerts set status = $2, note = coalesce(nullif($3,''), note) where id = $1", [alertId, status, note]);
      await q("insert into alert_notes (alert_id, body) values ($1, $2)", [alertId, `${status === "open" ? "Reopened" : `Marked ${status}`}${note ? `: ${note}` : ""}`]);
      // Confirmed money owed → ledger entry for the person (§11.11)
      if (status === "confirmed" && /^\d+(\.\d{1,2})?$/.test(ledger)) {
        const [w, fr = ""] = ledger.split(".");
        const cents = Number(w) * 100 + Number((fr + "00").slice(0, 2));
        const [a] = await q<{ person_id: number | null }>("select person_id from alerts where id = $1", [alertId]);
        if (!a?.person_id) throw new Error("This alert has no person to charge. Add the ledger entry on the person's page.");
        await q("insert into person_ledger (person_id, ts, type, amount_cents, alert_id, note) values ($1, current_date, 'adjustment', $2, $3, $4)",
          [a.person_id, cents, alertId, `Alert #${alertId}: ${note}`]);
      }
    }, "alerts.approve");
  } catch (e) {
    redirect(`/alerts/${alertId}?error=${encodeURIComponent((e as Error).message)}`);
  }
  revalidatePath("/", "layout");
  redirect(`/alerts/${alertId}?saved=1`);
}

export async function runRules(fd: FormData) {
  const month = String(fd.get("month") ?? "");
  const res = await db(async (_q, u) => runPython(["rules", "--month", month], u.id), "alerts.create");
  revalidatePath("/", "layout");
  const msg = res.ok ? `Rules ran: ${res.json?.created ?? 0} new alerts` : `Rules failed: ${res.error}`;
  redirect(`/alerts?m=${month.slice(0, 7)}&${res.ok ? "ran" : "error"}=${encodeURIComponent(msg)}`);
}

export async function closeAlertsBulk(fd: FormData) {
  const ids = String(fd.get("alert_ids") ?? "")
    .split(",")
    .map(Number)
    .filter((x) => Number.isFinite(x) && x > 0);
  const status = String(fd.get("status") ?? "explained");
  const note = String(fd.get("note") ?? "").trim();
  if (!ids.length) redirect("/alerts?error=Select+at+least+one+alert");
  if (!["explained", "confirmed"].includes(status)) redirect("/alerts?error=Invalid+status");
  if (!note) redirect("/alerts?error=A+note+is+required+to+close+alerts");
  try {
    await db(async (q) => {
      await q(
        "update alerts set status = $2, note = coalesce(nullif($3,''), note) where id = any($1) and status = 'open'",
        [ids, status, note],
      );
      for (const id of ids) {
        await q("insert into alert_notes (alert_id, body) values ($1, $2)", [id, `Bulk ${status}: ${note}`]);
      }
    }, "alerts.approve");
  } catch (e) {
    redirect(`/alerts?error=${encodeURIComponent((e as Error).message)}`);
  }
  revalidatePath("/", "layout");
  redirect(`/alerts?ran=${encodeURIComponent(`Marked ${ids.length} alert(s) as ${status}.`)}`);
}
