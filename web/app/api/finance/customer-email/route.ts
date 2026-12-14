import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { runPython } from "@/lib/python";

const valid = (id: unknown, kind: unknown) => /^\d{1,15}$/.test(String(id ?? "")) && ["invoice", "portal"].includes(String(kind));

/** GET ?kind=invoice|portal&id=N → what the email would say: { to, subject, body, attachment }. id = the invoice, or the customer for "portal" */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "finance.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const p = req.nextUrl.searchParams;
  if (!valid(p.get("id"), p.get("kind"))) return NextResponse.json({ error: "id and kind (invoice or portal) are needed" }, { status: 400 });
  const r = await runPython(["customer-email", "--id", p.get("id")!, "--kind", p.get("kind")!], u.id);
  return r.ok ? NextResponse.json(r.json, { headers: { "cache-control": "private, no-store" } }) : NextResponse.json({ error: r.error ?? "failed" }, { status: 400 });
}

/** POST { kind, id } → saves it in Gmail Drafts. Nothing is sent. → the same, plus { draft, mailbox } */
export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "finance.edit")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const b = (await req.json().catch(() => null)) as { id?: unknown; kind?: unknown } | null;
  if (!valid(b?.id, b?.kind)) return NextResponse.json({ error: "id and kind (invoice or portal) are needed" }, { status: 400 });
  const r = await runPython(["customer-email", "--id", String(b!.id), "--kind", String(b!.kind), "--draft"], u.id);
  return r.ok ? NextResponse.json(r.json) : NextResponse.json({ error: r.error ?? "failed" }, { status: 400 });
}
