"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";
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
         on conflict (org_id, name) do update set mc = coalesce(customers.mc, excluded.mc) returning coalesce(merged_into, id) id`, [b.name, b.mc ?? null, b.email ?? null, b.phone ?? null]);
      await q("update ai_inbox set suggestions = suggestions || jsonb_build_object('customer_id', $2::bigint), updated_at = now() where id = $1", [id, c.id]);
    }, "dispatch.edit", "dispatch.create");
  } catch (e) {
    rethrowNext(e);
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
    rethrowNext(e);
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
    rethrowNext(e);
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

type InvoiceDraftSugg = {
  load_id?: number;
  entity_id?: number;
  customer_id?: number;
  linehaul_description?: string;
  rate_cents?: number;
  expenses?: { load_expense_id?: number; description: string; amount_cents: number }[];
};

/** 1-click approval for an AI invoice_draft proposal -> creates a draft invoice + lines. */
export async function approveInvoiceDraft(id: number, fd: FormData) {
  let newInvoiceId = 0;
  try {
    const dueDate = s(fd.get("due_date"));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error("Choose a valid due date.");
    const notes = s(fd.get("notes")) || null;
    await db(async (q, u) => {
      const [it] = await q<{ proposal_type: string | null; suggestions: InvoiceDraftSugg }>(
        "select proposal_type, suggestions from ai_inbox where id = $1 and status = 'new'",
        [id],
      );
      if (!it || it.proposal_type !== "invoice_draft") throw new Error("Proposal already handled.");
      const sg = it.suggestions ?? {};
      if (!sg.load_id || !sg.entity_id || !sg.customer_id || !sg.rate_cents) {
        throw new Error("Missing load, company, or customer details.");
      }
      const [currentLoad] = await q<{ customer_id: number | null; revenue_cents: number }>(
        "select customer_id, revenue_cents from loads where id = $1",
        [sg.load_id],
      );
      if (!currentLoad) throw new Error("Load not found.");
      if (currentLoad.customer_id !== sg.customer_id || Number(currentLoad.revenue_cents) !== Number(sg.rate_cents)) {
        throw new Error("The load's customer or rate changed after this proposal was created — reject this item or wait for the refreshed proposal.");
      }
      const [numRow] = await q<{ next: string }>(
        `select 'INV-' || lpad((coalesce(max(nullif(regexp_replace(invoice_number, '\\D', '', 'g'), '')::bigint), 1000) + 1)::text, 5, '0') next from invoices`,
      );
      const invNum = numRow.next;
      const [inv] = await q<{ id: number }>(
        `insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date, status, notes)
         values ($1, $2, $3, current_date, $4::date, 'draft', $5) returning id`,
        [sg.entity_id, sg.customer_id, invNum, dueDate, notes],
      );
      newInvoiceId = inv.id;
      await q(
        `insert into invoice_lines (invoice_id, load_id, description, amount_cents)
         values ($1, $2, $3, $4)`,
        [inv.id, sg.load_id, sg.linehaul_description || `Load #${sg.load_id}`, sg.rate_cents],
      );
      for (const exp of sg.expenses ?? []) {
        await q(
          `insert into invoice_lines (invoice_id, load_id, load_expense_id, description, amount_cents)
           values ($1, $2, $3, $4, $5)`,
          [inv.id, sg.load_id, exp.load_expense_id ?? null, exp.description, exp.amount_cents],
        );
      }
      await q(
        `update ai_inbox
            set status = 'approved', result_load_id = $2, result_note = $3,
                reviewed_by = $4, reviewed_at = now(), updated_at = now()
          where id = $1`,
        [id, sg.load_id, `Created draft invoice ${invNum}`, u.id],
      );
    }, "finance.edit", "finance.create");
  } catch (e) {
    rethrowNext(e);
    back(id, (e as Error).message, true);
  }
  revalidatePath("/inbox");
  revalidatePath("/finance/invoices");
  redirect(`/finance/invoices/${newInvoiceId}?saved=${encodeURIComponent("Draft invoice created from AI proposal.")}`);
}

type DetentionSugg = {
  load_id?: number;
  suggested_cents?: number;
  description?: string;
};

/** 1-click approval for a detention_charge proposal -> records billable load_expense and attaches to draft invoice if open. */
export async function approveDetentionCharge(id: number, fd: FormData) {
  let loadId = 0;
  try {
    const cleanAmt = s(fd.get("amount")).replace(/[$,\s]/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(cleanAmt)) throw new Error("Enter a valid dollar amount.");
    const amountCents = Math.round(Number(cleanAmt) * 100);
    if (amountCents <= 0) throw new Error("Detention amount must be positive.");
    const desc = s(fd.get("description")) || "Detention charge";

    await db(async (q, u) => {
      const [it] = await q<{ proposal_type: string | null; suggestions: DetentionSugg }>(
        "select proposal_type, suggestions from ai_inbox where id = $1 and status = 'new'",
        [id],
      );
      if (!it || it.proposal_type !== "detention_charge") throw new Error("Proposal already handled.");
      const sg = it.suggestions ?? {};
      if (!sg.load_id) throw new Error("Missing load reference.");
      loadId = sg.load_id;

      const [exp] = await q<{ id: number }>(
        `insert into load_expenses (load_id, kind, amount_cents, paid_by, billable, note)
         values ($1, 'detention', $2, 'company', true, $3) returning id`,
        [loadId, amountCents, desc],
      );
      const [draft] = await q<{ invoice_id: number }>(
        `select il.invoice_id
           from invoice_lines il
           join invoices i on i.id = il.invoice_id
          where il.load_id = $1 and i.status = 'draft'
          order by i.id desc limit 1`,
        [loadId],
      );
      if (draft?.invoice_id) {
        await q(
          `insert into invoice_lines (invoice_id, load_id, load_expense_id, description, amount_cents)
           values ($1, $2, $3, $4, $5)`,
          [draft.invoice_id, loadId, exp.id, desc, amountCents],
        );
      }
      await q(
        `insert into load_events (load_id, kind, body, source) values ($1, 'note', $2, 'system')`,
        [loadId, `Approved detention billing: $${(amountCents / 100).toFixed(2)} — ${desc}`],
      );
      await q(
        `update ai_inbox
            set status = 'approved', result_load_id = $2, result_note = $3,
                reviewed_by = $4, reviewed_at = now(), updated_at = now()
          where id = $1`,
        [id, loadId, `Logged $${(amountCents / 100).toFixed(2)} billable detention`, u.id],
      );
    }, "dispatch.edit", "finance.edit");
  } catch (e) {
    rethrowNext(e);
    back(id, (e as Error).message, true);
  }
  revalidatePath("/inbox");
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}?saved=${encodeURIComponent("Billable detention recorded from AI proposal.")}`);
}
