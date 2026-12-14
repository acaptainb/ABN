import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { runPython } from "@/lib/python";

const valid = (v: unknown) => /^\d{1,15}$/.test(String(v ?? ""));

/** GET ?invoice_id=N → the billing packet as a PDF (invoice + rate con + signed POD + lumper receipts). */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "finance.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const id = req.nextUrl.searchParams.get("invoice_id");
  if (!valid(id)) return NextResponse.json({ error: "invoice_id is needed" }, { status: 400 });
  const dir = await mkdtemp(path.join(tmpdir(), "abn-packet-"));
  try {
    const out = path.join(dir, "packet.pdf");
    const r = await runPython(["billing-packet", "--invoice-id", String(id), "--out", out], u.id);
    if (!r.ok) return NextResponse.json({ error: r.error ?? "failed" }, { status: 400 });
    const j = r.json as { invoice_number: string; missing: string[] };
    return new NextResponse(new Uint8Array(await readFile(out)), {
      headers: {
        "content-type": "application/pdf", "cache-control": "private, no-store",
        "content-disposition": `inline; filename="${j.invoice_number.replace(/[^\w.-]/g, "_")}_packet.pdf"`,
        "x-missing": encodeURIComponent(j.missing.join("; ")),
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** POST { invoice_id } → save it as a draft in the company mailbox. Nothing is sent. → { draft, mailbox, to, missing } */
export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "finance.edit")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { invoice_id?: unknown } | null;
  if (!valid(body?.invoice_id)) return NextResponse.json({ error: "invoice_id is needed" }, { status: 400 });
  const r = await runPython(["billing-packet", "--invoice-id", String(body!.invoice_id), "--draft"], u.id);
  return r.ok ? NextResponse.json(r.json) : NextResponse.json({ error: r.error ?? "failed" }, { status: 400 });
}
