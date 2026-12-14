"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
const back = (msg: string, err = false): never => redirect(`/admin/email?${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);

export async function addMailbox(fd: FormData) {
  const address = s(fd.get("address")).toLowerCase();
  const pw = s(fd.get("app_password")).replace(/\s+/g, "");
  try {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) throw new Error("Enter the full Gmail address.");
    if (pw.length < 16) throw new Error("A Google app password is 16 letters (spaces don't matter).");
    await db(async (q) => {
      await q(`insert into mailboxes (address, app_password, imap_host) values ($1, $2, $3)
               on conflict (org_id, address) do update set app_password = excluded.app_password, active = true, last_error = null`,
        [address, pw, s(fd.get("imap_host")) || "imap.gmail.com"]);
    }, "settings.edit", "settings.manage");
  } catch (e) { rethrowNext(e); back((e as Error).message, true); }
  revalidatePath("/admin/email");
  back("Mailbox saved. ABN checks it every 2 minutes (only new mail; nothing is marked read or changed in Gmail).");
}

export async function toggleMailbox(id: number, active: boolean) {
  await db(async (q) => { await q("update mailboxes set active = $2 where id = $1", [id, active]); }, "settings.edit", "settings.manage");
  revalidatePath("/admin/email");
  back(active ? "Turned on." : "Turned off.");
}

export async function retryOutboundEmail(id: number) {
  await db(async (q) => {
    await q("update outbound_emails set status = 'queued', attempts = 0, last_error = null where id = $1 and status = 'failed'", [id]);
  }, "settings.edit", "settings.manage");
  revalidatePath("/admin/email");
  back("Re-queued for delivery.");
}
