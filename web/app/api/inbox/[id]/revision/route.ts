import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { runPython } from "@/lib/python";

/**
 * POST { keys?: string[] } → apply a revised rate confirmation to its load.
 * keys = the `key` of each accepted row in ai_inbox.diff_json; leave it out to accept every row that has one.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await getUser();
  if (!u || !has(u, "dispatch.edit")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { id } = await ctx.params;
  if (!/^\d{1,15}$/.test(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { keys?: unknown };
  const keys = body?.keys;
  if (keys !== undefined && !(Array.isArray(keys) && keys.length > 0 && keys.every((k) => typeof k === "string" && /^[a-z0-9_:]{1,60}$/.test(k)))) {
    return NextResponse.json({ error: "Choose at least one change" }, { status: 400 });
  }
  const r = await runPython(["apply-revision", "--inbox-id", id, ...(keys ? ["--keys", (keys as string[]).join(",")] : [])], u.id);
  return r.ok ? NextResponse.json(r.json) : NextResponse.json({ error: r.error ?? "failed" }, { status: 400 });
}
