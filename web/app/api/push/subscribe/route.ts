import { NextRequest, NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { isPushService, vapidConfig } from "@/lib/webpush";

export async function GET() {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  const cfg = vapidConfig();
  const [row] = await withUser(u.id, (q) =>
    q<{ n: number }>("select count(*)::int n from push_subscriptions where user_id = app.uid() and active"),
  );
  return NextResponse.json({
    configured: Boolean(cfg),
    publicKey: cfg?.publicKey ?? null,
    count: row?.n ?? 0,
  });
}

export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  let body: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const endpoint = String(body.endpoint ?? "").trim();
  const p256dh = String(body.keys?.p256dh ?? "").trim();
  const auth = String(body.keys?.auth ?? "").trim();
  if (!isPushService(endpoint) || !p256dh || !auth) {
    return NextResponse.json({ error: "This browser's push service isn't supported. Use Chrome, Edge, Firefox or Safari." }, { status: 400 });
  }
  const ua = (req.headers.get("user-agent") ?? "").slice(0, 240) || null;
  await withUser(u.id, (q) =>
    q(
      `insert into push_subscriptions (org_id, user_id, endpoint, p256dh, auth, user_agent, active, last_error)
       values (app.org_id(), app.uid(), $1, $2, $3, $4, true, null)
       on conflict (user_id, endpoint) do update set
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         active = true,
         last_error = null,
         updated_at = now()`,
      [endpoint, p256dh, auth, ua],
    ),
  );
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  let endpoint = "";
  try {
    const body = (await req.json()) as { endpoint?: string };
    endpoint = String(body.endpoint ?? "").trim();
  } catch {
    // deactivate all for this user if no body
  }
  await withUser(u.id, (q) =>
    endpoint
      ? q("update push_subscriptions set active = false, updated_at = now() where user_id = app.uid() and endpoint = $1", [endpoint])
      : q("update push_subscriptions set active = false, updated_at = now() where user_id = app.uid()", []),
  );
  return NextResponse.json({ ok: true });
}
