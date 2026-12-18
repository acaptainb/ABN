import { NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  if (!has(u, "settings.view", "settings.edit", "settings.manage")) {
    return NextResponse.json({ error: "You do not have permission to view Samsara settings." }, { status: 403 });
  }

  const data = await withUser(u.id, async (q) => {
    const [account] = await q<{
      id: number;
      label: string;
      active: boolean;
      status: string;
      last_ok_at: Date | null;
      last_error: string | null;
      updated_at: Date | null;
    }>(
      `select id, label, active, status, last_ok_at, last_error, updated_at
         from samsara_accounts
        order by active desc, id desc
        limit 1`,
    );
    const feeds = account
      ? await q<{
          feed: string;
          status: string;
          last_run_at: Date | null;
          last_ok_at: Date | null;
          last_error: string | null;
          items: number;
        }>(
          `select feed, status, last_run_at, last_ok_at, last_error, items
             from samsara_feeds
            where account_id = $1
            order by feed`,
          [account.id],
        )
      : [];
    const [hb] = await q<{ status: string; fresh: boolean }>(
      `select status, beat_at >= now() - interval '3 minutes' as fresh
         from worker_heartbeats
        where worker = 'worker'
        limit 1`,
    );
    return { account: account ?? null, feeds, workerRunning: Boolean(hb?.fresh) };
  });

  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
