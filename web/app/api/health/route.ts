import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Public health probe for Cloudflare Tunnel, systemd/launchd, and desktop watchdogs. */
export async function GET() {
  const start = Date.now();
  try {
    const res = await pool.query<{ db_time: Date }>("select now() as db_time");
    return NextResponse.json({
      ok: true,
      db: "up",
      db_time: res.rows[0]?.db_time?.toISOString() ?? null,
      latency_ms: Date.now() - start,
    });
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        db: "down",
        error: e instanceof Error ? e.message.split("\n")[0] : "Database unreachable",
        latency_ms: Date.now() - start,
      },
      { status: 503 },
    );
  }
}
