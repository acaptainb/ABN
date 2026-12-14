import { NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { sendWebPush, vapidConfig } from "@/lib/webpush";

export async function POST() {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  if (!vapidConfig()) {
    return NextResponse.json({ error: "Push keys (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) are not configured on the server yet." }, { status: 503 });
  }
  const subs = await withUser(u.id, (q) =>
    q<{ id: number; endpoint: string; p256dh: string; auth: string }>(
      "select id, endpoint, p256dh, auth from push_subscriptions where user_id = app.uid() and active",
    ),
  );
  if (!subs.length) {
    return NextResponse.json({ error: "Enable browser notifications on this device first." }, { status: 400 });
  }

  let sent = 0;
  let lastErr: string | null = null;
  for (const s of subs) {
    const res = await sendWebPush(s, {
      title: "ABN Push Test",
      body: `Push notifications are working for ${u.name}.`,
      link: "/notifications",
    });
    if (res.ok) {
      sent++;
      await withUser(u.id, (q) => q("update push_subscriptions set last_sent_at = now(), last_error = null where id = $1", [s.id]));
    } else {
      lastErr = res.error ?? `HTTP ${res.status}`;
      await withUser(u.id, (q) =>
        q("update push_subscriptions set active = case when $2 then false else active end, last_error = $3, updated_at = now() where id = $1", [s.id, Boolean(res.gone), lastErr]),
      );
    }
  }
  if (!sent) return NextResponse.json({ error: lastErr ?? "Delivery failed" }, { status: 502 });
  return NextResponse.json({ ok: true, sent });
}
