"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";
import { runPython } from "@/lib/python";

/** "$1,250.50" → 125050. null when it isn't a positive dollar amount. */
function toCents(raw: FormDataEntryValue | null): number | null {
  const v = String(raw ?? "").replace(/[$,\s]/g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) return null;
  const [w, fr = ""] = v.split(".");
  return Number(w) * 100 + Number((fr + "00").slice(0, 2)) || null;
}
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Run a change on one alert and come back to it, with the reason when the database refuses. */
async function change(alertId: number, work: Parameters<typeof db<void>>[0]) {
  let error = "";
  try {
    await db(work, "alerts.approve");
  } catch (e) {
    if ((e as { digest?: string }).digest?.startsWith("NEXT_")) throw e;   // sign-in redirect
    const err = e as { code?: string; constraint?: string; message: string };
    error = err.constraint?.startsWith("recoveries_") && err.code === "23505" ? "That proof is already used for another recovery." : err.code === "42501" ? "Your role can't do this." : err.message;
  }
  revalidatePath("/", "layout");
  redirect(`/alerts/${alertId}?${error ? `error=${encodeURIComponent(error)}` : "saved=1"}`);
}

export async function addRecovery(alertId: number, fd: FormData) {
  const cents = toCents(fd.get("amount")), on = String(fd.get("recovered_on") ?? ""), note = String(fd.get("note") ?? "").trim();
  const [proof, pid] = String(fd.get("proof") ?? "").split(":");
  await change(alertId, async (q) => {
    if (!cents) throw new Error("Enter the amount in dollars, like 250.00.");
    if (!isDate(on)) throw new Error("Pick the date the money came back.");
    if (!note) throw new Error("Write a short note about how it came back.");
    await q("insert into recoveries (alert_id, kind, amount_cents, recovered_on, bank_tx_id, ledger_id, note) values ($1, $2, $3, $4, $5, $6, $7)",
      [alertId, String(fd.get("kind")), cents, on, proof === "bank" ? Number(pid) : null, proof === "ledger" ? Number(pid) : null, note]);
  });
}

export async function removeRecovery(alertId: number, id: number) {
  await change(alertId, async (q) => { await q("delete from recoveries where id = $1 and alert_id = $2", [id, alertId]); });
}

/** "This is fine": the alert's rule stays quiet for this truck, person or wording. */
export async function addException(alertId: number, fd: FormData) {
  const max = String(fd.get("max") ?? "").trim(), text = String(fd.get("text_contains") ?? "").trim(), reason = String(fd.get("reason") ?? "").trim(), until = String(fd.get("until") ?? "");
  await change(alertId, async (q) => {
    const [a] = await q<{ rule_code: string; truck_id: number | null; person_id: number | null; status: string }>("select rule_code, truck_id, person_id, status from alerts where id = $1", [alertId]);
    if (!a) throw new Error("This alert no longer exists.");
    const truck = fd.get("truck") === "on" ? a.truck_id : null, person = fd.get("person") === "on" ? a.person_id : null;
    if (!truck && !person && text.length < 4) throw new Error("Pick the truck, the person, or type at least 4 letters from the alert.");
    if (reason.length < 5) throw new Error("Write the reason, at least 5 letters.");
    if (max && !toCents(max)) throw new Error("“Still alert above” must be a dollar amount, like 500.00.");
    await q("insert into alert_exceptions (rule_code, truck_id, person_id, text_contains, max_cents, until, reason) values ($1, $2, $3, $4, $5, $6, $7)",
      [a.rule_code, truck, person, text || null, max ? toCents(max) : null, isDate(until) ? until : null, reason]);
    if (fd.get("close") === "on" && a.status === "open") {
      await q("update alerts set status = 'explained', note = $2 where id = $1", [alertId, reason]);
      await q("insert into alert_notes (alert_id, body) values ($1, $2)", [alertId, `Exception added and marked explained: ${reason}`]);
    }
  });
}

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
    rethrowNext(e);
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
    rethrowNext(e);
    redirect(`/alerts?error=${encodeURIComponent((e as Error).message)}`);
  }
  revalidatePath("/", "layout");
  redirect(`/alerts?ran=${encodeURIComponent(`Marked ${ids.length} alert(s) as ${status}.`)}`);
}
