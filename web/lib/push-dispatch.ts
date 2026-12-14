// Sends waiting notifications to phones and browsers that turned them on. Runs inside the web server (instrumentation.ts), every 15 seconds.
import { Pool } from "pg";
import { sendWebPush } from "./webpush.ts";

type Row = { notification_id: number | string; title: string; body: string | null; link: string | null; sub_id: number | string; endpoint: string; p256dh: string; auth: string };
const g = globalThis as unknown as { abnPush?: boolean };

export function startPush() {
  if (g.abnPush || process.env.ABN_BACKGROUND === "0" || process.env.ABN_DEMO === "1" || !process.env.DATABASE_URL) return;
  g.abnPush = true;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  pool.on("error", () => {});                // the database restarted: the next round connects again
  let quiet = false;
  const round = async () => {
    try {
      await deliver(pool);
      quiet = false;
    } catch (e) {
      if (!quiet) console.error("[abn:push]", (e as Error).message.split("\n")[0]);
      quiet = true;                          // once per outage, not every 15 seconds
    } finally {
      setTimeout(round, 15_000).unref();
    }
  };
  setTimeout(round, 5_000).unref();
}

async function deliver(pool: Pool) {
  const c = await pool.connect();
  try {
    await c.query("select set_config('app.worker', '1', false)");
    const { rows } = await c.query<Row>("select * from app.pending_push_deliveries(100)");
    const by = new Map<string, Row[]>();
    for (const r of rows) by.set(String(r.notification_id), [...(by.get(String(r.notification_id)) ?? []), r]);
    for (const [id, targets] of by) {
      // marked first: a phone that buzzes twice is worse than one alert that only shows in the app
      await c.query("select app.mark_push_sent($1)", [id]);
      await Promise.all(targets.map(async (t) => {
        const r = await sendWebPush(t, { title: t.title, body: t.body ?? "", link: t.link ?? "/notifications" }).catch((e) => ({ ok: false, gone: false, error: (e as Error).message }));
        await c.query("select app.mark_push_sub_result($1, $2, $3, $4)", [t.sub_id, r.ok, Boolean(r.gone), r.ok ? null : (r.error ?? "failed").slice(0, 300)]);
      }));
    }
  } finally {
    c.release();
  }
}
