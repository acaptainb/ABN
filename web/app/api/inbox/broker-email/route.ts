import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { runPython } from "@/lib/python";

const KINDS = new Set(["status", "late", "detention", "pod"]);
const valid = (id: unknown, kind: unknown) => /^\d{1,15}$/.test(String(id ?? "")) && KINDS.has(String(kind));

/** GET ?load_id=N&kind=status|late|detention|pod → what the email would say: { to, subject, body, reply, warning, attachment } */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "dispatch.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const p = req.nextUrl.searchParams;
  if (!valid(p.get("load_id"), p.get("kind"))) return NextResponse.json({ error: "load_id and kind (status, late, detention or pod) are needed" }, { status: 400 });
  const r = await runPython(["broker-email", "--load-id", p.get("load_id")!, "--kind", p.get("kind")!], u.id);
  return r.ok ? NextResponse.json(r.json, { headers: { "cache-control": "private, no-store" } }) : NextResponse.json({ error: r.error ?? "failed" }, { status: 400 });
}

/** POST { load_id, kind } → saves it as a draft in the company mailbox. Nothing is sent. → the same, plus { draft, mailbox } */
export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "dispatch.edit")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const b = (await req.json().catch(() => null)) as { load_id?: unknown; kind?: unknown } | null;
  if (!valid(b?.load_id, b?.kind)) return NextResponse.json({ error: "load_id and kind (status, late, detention or pod) are needed" }, { status: 400 });
  const r = await runPython(["broker-email", "--load-id", String(b!.load_id), "--kind", String(b!.kind), "--draft"], u.id);
  return r.ok ? NextResponse.json(r.json) : NextResponse.json({ error: r.error ?? "failed" }, { status: 400 });
}
