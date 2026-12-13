import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { runPython } from "@/lib/python";

/**
 * GET [?bank_tx_id=N] → which open invoices each unlinked bank deposit probably pays (within $30, for bank/factoring fees).
 * Read-only: these are proposals for a person to confirm.
 */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "finance.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const id = req.nextUrl.searchParams.get("bank_tx_id");
  if (id !== null && !/^\d{1,15}$/.test(id)) return NextResponse.json({ error: "bank_tx_id must be a number" }, { status: 400 });
  const r = await runPython(["match-deposits", ...(id ? ["--bank-tx-id", id] : [])], u.id);
  return r.ok ? NextResponse.json(r.json) : NextResponse.json({ error: r.error ?? "failed" }, { status: 500 });
}
