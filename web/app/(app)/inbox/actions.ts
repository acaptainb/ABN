"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import { runPython } from "@/lib/python";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
const back = (id: number, msg: string, err = false): never =>
  redirect(`/inbox/${id}?${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);

export async function rejectItem(id: number, fd: FormData) {
  const reason = s(fd.get("reason"));
  if (!reason) back(id, "Say why you're rejecting it (helps spot AI mistakes).", true);
  await db(async (q, u) => {
    await q("update ai_inbox set status = 'rejected', result_note = $2, reviewed_by = $3, reviewed_at = now(), updated_at = now() where id = $1 and status = 'new'", [id, reason, u.id]);
  }, "dispatch.edit", "finance.edit");
  revalidatePath("/inbox");
  redirect("/inbox?saved=Rejected");
}

/** Create the customer the AI found on the paperwork (when it isn't in ABN yet). */
export async function createCustomerFromItem(id: number) {
  try {
    await db(async (q) => {
      const [it] = await q<{ extracted: { broker?: { name?: string; mc?: string; email?: string; phone?: string } }; suggestions: Record<string, unknown> }>(
        "select extracted, suggestions from ai_inbox where id = $1", [id]);
      const b = it?.extracted?.broker ?? {};
      if (!b.name) throw new Error("No broker name on this document.");
      const [c] = await q<{ id: number }>(
        `insert into customers (name, kind, mc, email, phone) values ($1, 'broker', $2, $3, $4)
         on conflict (org_id, name) do update set mc = coalesce(customers.mc, excluded.mc) returning id`, [b.name, b.mc ?? null, b.email ?? null, b.phone ?? null]);
      await q("update ai_inbox set suggestions = suggestions || jsonb_build_object('customer_id', $2::bigint), updated_at = now() where id = $1", [id, c.id]);
    }, "dispatch.edit", "dispatch.create");
  } catch (e) {
    back(id, (e as Error).message, true);
  }
  revalidatePath(`/inbox/${id}`);
  back(id, "Customer added.");
}

/** BOL / POD / lumper receipt: attach the document to the load. */
export async function approveDocument(id: number, fd: FormData) {
  const loadId = Number(s(fd.get("load_id")));
  const delivered = fd.get("mark_delivered") === "on";
  try {
    if (!loadId) throw new Error("Choose the load this paperwork belongs to.");
    await db(async (q, u) => {
      const [it] = await q<{ document_id: number | null; doc_kind: string | null }>("select document_id, doc_kind from ai_inbox where id = $1 and status = 'new'", [id]);
      if (!it) throw new Error("Already handled.");
      if (it.document_id) await q("update documents set load_id = $2, category = 'load' where id = $1", [it.document_id, loadId]);
      await q("insert into load_events (load_id, kind, body, source) values ($1, 'document', $2, 'email')", [loadId, `${(it.doc_kind ?? "document").toUpperCase()} received by email (AI inbox)`]);
      if (delivered) await q("update loads set dispatch_status = 'delivered', updated_note = 'POD received' where id = $1 and dispatch_status not in ('delivered','completed','cancelled')", [loadId]);
      await q("update ai_inbox set status = 'approved', result_load_id = $2, reviewed_by = $3, reviewed_at = now(), updated_at = now() where id = $1", [id, loadId, u.id]);
    }, "dispatch.edit");
  } catch (e) {
    back(id, (e as Error).message, true);
  }
  revalidatePath("/inbox");
  redirect(`/dispatch/loads/${loadId}?saved=${encodeURIComponent("Paperwork attached from the AI inbox.")}`);
}

/** Remittance: record the customer payment and apply it to the matched invoices. */
export async function approvePayment(id: number, fd: FormData) {
  const customer = Number(s(fd.get("customer_id")));
  const date = s(fd.get("received_on"));
  try {
    if (!customer || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Choose the customer and the date received.");
    await db(async (q, u) => {
      const [it] = await q<{ suggestions: { payments?: { invoice_id: number | null; amount_cents: number }[] } }>(
        "select suggestions from ai_inbox where id = $1 and status = 'new'", [id]);
      if (!it) throw new Error("Already handled.");
      const pays = it.suggestions.payments ?? [];
      const total = pays.reduce((a, p) => a + p.amount_cents, 0);
      if (!total) throw new Error("No payment amounts found.");
      const [p] = await q<{ id: number }>(
        "insert into customer_payments (customer_id, received_on, amount_cents, method, reference, notes) values ($1, $2, $3, $4, $5, 'From AI inbox (remittance)') returning id",
        [customer, date, total, s(fd.get("method")) || null, s(fd.get("reference")) || null]);
      for (const x of pays) {
        if (x.invoice_id) await q("insert into payment_allocations (payment_id, invoice_id, amount_cents) values ($1, $2, $3)", [p.id, x.invoice_id, x.amount_cents]);
      }
      await q("update ai_inbox set status = 'approved', reviewed_by = $2, reviewed_at = now(), updated_at = now(), result_note = 'payment #' || $3 where id = $1", [id, u.id, p.id]);
    }, "finance.edit", "finance.create");
  } catch (e) {
    back(id, (e as Error).message, true);
  }
  revalidatePath("/inbox");
  redirect("/finance/payments?saved=Payment+recorded+from+the+AI+inbox");
}

/** Mark something as handled without creating anything (e.g. info-only email). */
export async function dismissItem(id: number) {
  await db(async (q, u) => {
    await q("update ai_inbox set status = 'approved', result_note = 'Marked handled', reviewed_by = $2, reviewed_at = now(), updated_at = now() where id = $1 and status = 'new'", [id, u.id]);
  }, "dispatch.edit", "finance.edit");
  revalidatePath("/inbox");
  redirect("/inbox?saved=Marked+handled");
}

/** “Read with AI” on an uploaded document → queued for the local AI; the result appears in the AI inbox by itself. */
export async function readWithAI(documentId: number) {
  await db(async (q) => {
    const [busy] = await q<{ id: number }>("select id from ai_jobs where kind = 'read_doc' and status in ('queued','running') and payload->>'document_id' = $1", [String(documentId)]);
    if (!busy) await q("insert into ai_jobs (kind, priority, payload) values ('read_doc', 1, jsonb_build_object('document_id', $1::bigint))", [documentId]);
  }, "dispatch.edit", "finance.edit", "documents.edit");
  redirect(`/inbox?saved=${encodeURIComponent("Reading it now — it will show up here in a minute (local AI, one document at a time).")}`);
}

/** Try an email or document again after the AI failed on it. */
export async function retryJob(kind: "read_email" | "read_doc", id: number) {
  await db(async (q) => {
    if (kind === "read_email") await q("update email_messages set status = 'queued', error = null where id = $1", [id]);
    await q(`insert into ai_jobs (kind, priority, payload) values ($1, 1, jsonb_build_object($2::text, $3::bigint))`,
      [kind, kind === "read_email" ? "email_id" : "document_id", id]);
  }, "dispatch.edit", "finance.edit");
  revalidatePath("/inbox");
  redirect("/inbox?status=error&saved=Trying+again");
}

/** Check email now (instead of waiting for the next automatic check). */
export async function checkEmailNow() {
  const r = await db(async (_q, u) => runPython(["email"], u.id, 600_000), "dispatch.edit", "finance.edit");
  revalidatePath("/inbox");
  const j = (r.json ?? {}) as Record<string, number | string>;
  redirect(`/inbox?${r.ok ? "saved" : "error"}=${encodeURIComponent(r.ok ? `Email checked: ${j.queued ?? 0} new to read, ${j.ignored ?? 0} ignored` : (r.error ?? "failed"))}`);
}
