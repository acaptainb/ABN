import { NextRequest, NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";

/** Generate a one-time 6-digit Telegram pairing code for any signed-in user or driver. */
export async function POST() {
  const u = await getUser();
  if (!u) {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }
  try {
    const row = await withUser(u.id, async (q) => {
      const [r] = await q<{ code: string; expires_at: Date }>("select code, expires_at from app.create_telegram_code()");
      return r;
    });
    return NextResponse.json({ code: row.code, expires_at: row.expires_at.toISOString() });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.split("\n")[0] }, { status: 400 });
  }
}

/** Unlink the driver's own active Telegram chat. */
export async function DELETE(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const linkId = Number(body?.linkId);
  if (!linkId) return NextResponse.json({ error: "Missing linkId" }, { status: 400 });
  try {
    await withUser(u.id, async (q) => {
      const [r] = await q<{ ok: boolean }>("select app.unlink_telegram($1) ok", [linkId]);
      if (!r?.ok) throw new Error("Telegram link not found or not allowed");
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.split("\n")[0] }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
