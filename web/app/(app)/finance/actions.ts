"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
function cents(v: FormDataEntryValue | null): number | null {
  const m = s(v).replace(/[$,\s]/g, "");
  if (!m) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(m)) throw new Error("Enter a dollar amount like 1250.00");
  const neg = m.startsWith("-");
  const [w, f = ""] = m.replace("-", "").split(".");
  const c = Number(w) * 100 + Number((f + "00").slice(0, 2));
  return neg ? -c : c;
}
function back(path: string, msg: string, err = false): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);
}

/** Draft invoice from chosen loads (+ their billable expenses). */
export async function createInvoice(fd: FormData) {
  const customer = Number(s(fd.get("customer_id")));
  const loadIds = fd.getAll("load_id").map(Number).filter(Boolean);
  let id = 0;
  try {
    if (!customer) throw new Error("Choose a customer.");
    if (!loadIds.length) throw new Error("Tick at least one load.");
    id = await db(async (q) => {
      const loads = await q<{ id: number; entity_id: number; label: string; revenue_cents: number }>(
        `select id, entity_id, 'Load ' || coalesce(load_number, trip_id) || ' · ' || coalesce(origin_city || ', ' || origin_state, '') || ' → ' || coalesce(dest_city || ', ' || dest_state, '') || ' · ' || to_char(pu_date, 'Mon DD') label, revenue_cents
           from loads where id = any($1) and customer_id = $2`, [loadIds, customer]);
      if (!loads.length) throw new Error("Those loads don't belong to this customer.");
      const entities = [...new Set(loads.map((l) => l.entity_id))];
      if (entities.length > 1) throw new Error("Loads run under different companies (LLCs) need separate invoices.");
      const [{ terms }] = await q<{ terms: number }>("select payment_terms_days terms from customers where id = $1", [customer]);
      const [{ next }] = await q<{ next: string }>(
        `select 'INV-' || lpad((coalesce(max(nullif(regexp_replace(invoice_number, '\\D', '', 'g'), '')::bigint), 1000) + 1)::text, 5, '0') next from invoices`);
      const [inv] = await q<{ id: number }>(
        "insert into invoices (entity_id, customer_id, invoice_number, issue_date, due_date) values ($1, $2, $3, current_date, current_date + $4::int) returning id",
        [entities[0], customer, next, terms]);
      for (const l of loads) {
        await q("insert into invoice_lines (invoice_id, load_id, description, amount_cents) values ($1, $2, $3, $4)", [inv.id, l.id, l.label, l.revenue_cents]);
        const extras = await q<{ id: number; kind: string; amount_cents: number }>(
          "select id, kind, amount_cents from load_expenses where load_id = $1 and billable", [l.id]);
        for (const e of extras) {
          await q("insert into invoice_lines (invoice_id, load_id, load_expense_id, description, amount_cents) values ($1, null, $2, $3, $4)",
            [inv.id, e.id, `  ${e.kind[0].toUpperCase()}${e.kind.slice(1)} (load ${l.label.split(" · ")[0].replace("Load ", "")})`, e.amount_cents]);
        }
      }
      return inv.id;
    }, "finance.create", "finance.edit");
  } catch (e) {
    rethrowNext(e);
    const err = e as { message: string };
    back(`/finance/invoices/new?customer=${customer || ""}`, err.message.includes("another invoice") ? "One of those loads is already on another invoice." : err.message, true);
  }
  revalidatePath("/finance/invoices");
  redirect(`/finance/invoices/${id}?saved=Draft+created`);
}

export async function addInvoiceLine(id: number, fd: FormData) {
  try {
    const amount = cents(fd.get("amount"));
    const desc = s(fd.get("description"));
    if (!desc || amount == null) throw new Error("Enter a description and amount.");
    await db(async (q) => {
      const [i] = await q<{ status: string }>("select status from invoices where id = $1", [id]);
      if (i?.status !== "draft") throw new Error("Only draft invoices can change.");
      await q("insert into invoice_lines (invoice_id, description, amount_cents) values ($1, $2, $3)", [id, desc, amount]);
    }, "finance.edit");
  } catch (e) {
    rethrowNext(e);
    back(`/finance/invoices/${id}`, (e as Error).message, true);
  }
  revalidatePath(`/finance/invoices/${id}`);
  redirect(`/finance/invoices/${id}`);
}

export async function dropInvoiceLine(id: number, lineId: number) {
  await db(async (q) => {
    await q("delete from invoice_lines where id = $1 and invoice_id = $2 and (select status from invoices where id = $2) = 'draft'", [lineId, id]);
  }, "finance.edit");
  revalidatePath(`/finance/invoices/${id}`);
  redirect(`/finance/invoices/${id}`);
}

export async function setInvoiceStatus(id: number, status: "sent" | "void", fd: FormData) {
  try {
    await db(async (q) => {
      if (status === "void") {
        const reason = s(fd.get("reason"));
        if (!reason) throw new Error("Give a reason to void.");
        const [{ paid }] = await q<{ paid: number }>("select coalesce(sum(amount_cents),0)::bigint paid from payment_allocations where invoice_id = $1", [id]);
        if (Number(paid) > 0) throw new Error("Payments are applied to this invoice. Remove them first.");
        await q("update invoices set status = 'void', void_reason = $2 where id = $1", [id, reason]);
      } else {
        await q("update invoices set status = 'sent', sent_at = now(), issue_date = least(issue_date, current_date) where id = $1 and status = 'draft'", [id]);
      }
    }, "finance.edit");
  } catch (e) {
    rethrowNext(e);
    back(`/finance/invoices/${id}`, (e as Error).message, true);
  }
  revalidatePath("/finance/invoices");
  back(`/finance/invoices/${id}`, status === "void" ? "Invoice voided. Its loads can go on a new invoice." : "Marked as sent.");
}

/** Record money received from a customer and apply it (oldest open invoices first unless one is chosen). */
export async function recordPayment(fd: FormData) {
  const customer = Number(s(fd.get("customer_id")));
  const onlyInvoice = Number(s(fd.get("invoice_id"))) || null;
  const backTo = onlyInvoice ? `/finance/invoices/${onlyInvoice}` : "/finance/payments";
  try {
    const amount = cents(fd.get("amount"));
    const date = s(fd.get("received_on"));
    if (!customer || !amount || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Enter customer, date and amount.");
    await db(async (q) => {
      const [p] = await q<{ id: number }>(
        "insert into customer_payments (customer_id, received_on, amount_cents, method, reference, notes) values ($1,$2,$3,$4,$5,$6) returning id",
        [customer, date, amount, s(fd.get("method")) || null, s(fd.get("reference")) || null, s(fd.get("notes")) || null]);
      const open = await q<{ invoice_id: number; balance_cents: number }>(
        `select invoice_id, balance_cents from invoice_balances where customer_id = $1 and status = 'sent' and balance_cents > 0
           and ($2::bigint is null or invoice_id = $2) order by due_date, invoice_id`, [customer, onlyInvoice]);
      let left = amount;
      for (const o of open) {
        if (left <= 0) break;
        const apply = Math.min(left, Number(o.balance_cents));
        await q("insert into payment_allocations (payment_id, invoice_id, amount_cents) values ($1, $2, $3)", [p.id, o.invoice_id, apply]);
        left -= apply;
      }
    }, "finance.create", "finance.edit");
  } catch (e) {
    rethrowNext(e);
    back(backTo, (e as Error).message, true);
  }
  revalidatePath("/finance");
  back(backTo, "Payment recorded.");
}

/** Confirm a suggested bank deposit → invoice match and link customer_payments.bank_tx_id. */
export async function confirmDepositMatch(fd: FormData) {
  const bankTxId = Number(s(fd.get("bank_tx_id")));
  const customerId = Number(s(fd.get("customer_id")));
  const receivedOn = s(fd.get("received_on"));
  const amountCents = Number(s(fd.get("amount_cents")));
  const invoiceIds = s(fd.get("invoice_ids")).split(",").map(Number).filter(Boolean);
  const diffCents = Number(s(fd.get("difference_cents")) || 0);
  try {
    if (!bankTxId || !customerId || !Number.isFinite(amountCents) || amountCents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(receivedOn) || !invoiceIds.length) {
      throw new Error("Missing deposit match fields.");
    }
    await db(async (q) => {
      const [existing] = await q<{ id: number }>("select id from customer_payments where bank_tx_id = $1", [bankTxId]);
      if (existing) throw new Error("This bank deposit is already linked to a payment.");
      const notes = diffCents !== 0 ? `Matched deposit #${bankTxId} (fee/variance ${(diffCents / 100).toFixed(2)})` : `Matched deposit #${bankTxId}`;
      const [p] = await q<{ id: number }>(
        "insert into customer_payments (customer_id, received_on, amount_cents, method, reference, bank_tx_id, notes) values ($1,$2,$3,$4,$5,$6,$7) returning id",
        [customerId, receivedOn, amountCents, "Bank deposit", `Bank #${bankTxId}`, bankTxId, notes],
      );
      const open = await q<{ invoice_id: number; balance_cents: number }>(
        `select invoice_id, balance_cents from invoice_balances where customer_id = $1 and status = 'sent' and balance_cents > 0 and invoice_id = any($2) order by due_date, invoice_id`,
        [customerId, invoiceIds],
      );
      let left = amountCents;
      for (const o of open) {
        if (left <= 0) break;
        const apply = Math.min(left, Number(o.balance_cents));
        await q("insert into payment_allocations (payment_id, invoice_id, amount_cents) values ($1, $2, $3)", [p.id, o.invoice_id, apply]);
        left -= apply;
      }
    }, "finance.create", "finance.edit");
  } catch (e) {
    rethrowNext(e);
    back("/finance/payments", (e as Error).message, true);
  }
  revalidatePath("/finance");
  revalidatePath("/finance/payments");
  revalidatePath("/finance/invoices");
  revalidatePath("/expenses");
  back("/finance/payments", "Deposit matched and applied.");
}
