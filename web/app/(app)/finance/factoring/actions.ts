"use server";

import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";

export type FactorActionState = {
  ok?: string;
  error?: string;
};

function parsePositiveId(raw: FormDataEntryValue | null, label: string): number {
  const n = Number(String(raw ?? "").trim());
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Invalid ${label}.`);
  return n;
}

function parseOptionalId(raw: FormDataEntryValue | null): number | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid selection.");
  return n;
}

function parseDate(raw: FormDataEntryValue | null, fallbackToday = true): string {
  const s = String(raw ?? "").trim();
  if (!s && fallbackToday) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("Date must be YYYY-MM-DD.");
  return s;
}

function parseCents(raw: FormDataEntryValue | null, opts: { allowEmpty?: boolean; allowNegative?: boolean } = {}): number | null {
  const clean = String(raw ?? "").trim().replace(/[$,\s]/g, "");
  if (!clean) {
    if (opts.allowEmpty) return null;
    return 0;
  }
  if (!/^-?\d+(\.\d{1,2})?$/.test(clean)) throw new Error(`Invalid dollar amount: ${raw}`);
  const cents = Math.round(Number(clean) * 100);
  if (!Number.isSafeInteger(cents)) throw new Error("Amount out of range.");
  if (!opts.allowNegative && cents < 0) throw new Error("Amount cannot be negative.");
  return cents;
}

function revalidateFactoring(): void {
  revalidatePath("/finance/factoring");
  revalidatePath("/finance/invoices");
  revalidatePath("/finance/payments");
  revalidatePath("/finance/pnl");
}

function errMsg(e: unknown): string {
  rethrowNext(e);
  return e instanceof Error ? e.message : "Unexpected factoring error.";
}

export async function factorSubmit(_prev: FactorActionState, formData: FormData): Promise<FactorActionState> {
  try {
    const companyId = parsePositiveId(formData.get("company_id"), "factoring company");
    const submittedOn = parseDate(formData.get("submitted_on"));
    const invoiceIds = formData
      .getAll("invoice_id")
      .map((v) => Number(String(v).trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (invoiceIds.length === 0) return { error: "Select at least one open invoice to submit." };

    const batchId = await db(async (q) => {
      const [row] = await q<{ batch_id: number }>(
        "select app.factor_submit($1::bigint, $2::bigint[], $3::date) as batch_id",
        [companyId, invoiceIds, submittedOn],
      );
      return row?.batch_id;
    }, "finance.edit");

    revalidateFactoring();
    return { ok: `Submitted batch #${batchId} (${invoiceIds.length} invoice${invoiceIds.length === 1 ? "" : "s"}).` };
  } catch (e) {
    return { error: errMsg(e) };
  }
}

export async function factorCancel(_prev: FactorActionState, formData: FormData): Promise<FactorActionState> {
  try {
    const batchId = parsePositiveId(formData.get("batch_id"), "batch");
    await db(async (q) => {
      await q("select app.factor_cancel($1::bigint)", [batchId]);
    }, "finance.edit");
    revalidateFactoring();
    return { ok: `Cancelled unfunded batch #${batchId}.` };
  } catch (e) {
    return { error: errMsg(e) };
  }
}

export async function factorFund(_prev: FactorActionState, formData: FormData): Promise<FactorActionState> {
  try {
    const batchId = parsePositiveId(formData.get("batch_id"), "batch");
    const fundedOn = parseDate(formData.get("funded_on"));
    const otherFeesCents = parseCents(formData.get("other_fees")) ?? 0;
    const bankTxId = parseOptionalId(formData.get("bank_tx_id"));

    const expected = await db(async (q) => {
      const [row] = await q<{ expected_cents: number }>(
        "select app.factor_fund($1::bigint, $2::date, $3::bigint, $4::bigint) as expected_cents",
        [batchId, fundedOn, otherFeesCents, bankTxId],
      );
      return row?.expected_cents ?? 0;
    }, "finance.edit");

    revalidateFactoring();
    return { ok: `Funded batch #${batchId} (net wire $${(expected / 100).toFixed(2)}).` };
  } catch (e) {
    return { error: errMsg(e) };
  }
}

export async function factorSettle(_prev: FactorActionState, formData: FormData): Promise<FactorActionState> {
  try {
    const itemId = parsePositiveId(formData.get("item_id"), "factored invoice");
    const closedOn = parseDate(formData.get("closed_on"));
    const collectedCents = parseCents(formData.get("collected"), { allowEmpty: true });
    const reserveCents = parseCents(formData.get("reserve_paid"), { allowEmpty: true });

    await db(async (q) => {
      await q("select app.factor_settle($1::bigint, $2::date, $3::bigint, $4::bigint)", [
        itemId,
        closedOn,
        collectedCents,
        reserveCents,
      ]);
    }, "finance.edit");

    revalidateFactoring();
    return { ok: "Invoice settled and reserve released." };
  } catch (e) {
    return { error: errMsg(e) };
  }
}

export async function factorChargeBack(_prev: FactorActionState, formData: FormData): Promise<FactorActionState> {
  try {
    const itemId = parsePositiveId(formData.get("item_id"), "factored invoice");
    const closedOn = parseDate(formData.get("closed_on"));
    const extraFeeCents = parseCents(formData.get("extra_fee")) ?? 0;
    const note = String(formData.get("note") ?? "").trim() || "Recourse charge-back";

    await db(async (q) => {
      await q("select app.factor_charge_back($1::bigint, $2::date, $3::bigint, $4::text)", [
        itemId,
        closedOn,
        extraFeeCents,
        note,
      ]);
    }, "finance.edit");

    revalidateFactoring();
    return { ok: "Recorded recourse charge-back and reopened customer balance." };
  } catch (e) {
    return { error: errMsg(e) };
  }
}
