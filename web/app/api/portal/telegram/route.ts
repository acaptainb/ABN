import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

/** Generate a one-time 6-digit Telegram pairing code for the signed-in user/driver. */
export async function POST() {
  const u = await getUser();
  if (!u || !has(u, "portal.view")) {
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
      await q(
        `update telegram_links set active = false, revoked_at = now()
          where id = $1 and active and (user_id = app.uid() or person_id = app.person_id())`,
        [linkId],
      );
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.split("\n")[0] }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
