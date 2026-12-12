// Background jobs inside the ABN server process (started once from instrumentation.ts).
// Email: every 2 minutes when Gmail is connected. Document text: every 10 minutes.
// Jobs never overlap, and a failure is logged and retried next round.
import { Pool } from "pg";
import { runPython } from "./python-core";

const g = globalThis as unknown as { abnJobs?: boolean };

async function automationUser(pool: Pool): Promise<number | null> {
  const r = await pool.query<{ user_id: number }>("select user_id from app.automation_users() order by org_id limit 1");
  return r.rows[0]?.user_id ?? null;
}

function every(ms: number, name: string, job: () => Promise<void>) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await job(); } catch (e) { console.error(`[abn:${name}]`, (e as Error).message); } finally { running = false; }
  };
  setTimeout(tick, 15_000);
  setInterval(tick, ms);
}

export function startBackgroundJobs() {
  if (g.abnJobs || process.env.ABN_BACKGROUND === "0") return;
  g.abnJobs = true;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    every(120_000, "email", async () => {
      const uid = await automationUser(pool);
      if (!uid) return;
      const r = await runPython(["email"], uid, 600_000);
      if (!r.ok) console.error("[abn:email]", r.error);
    });
  }
  every(600_000, "doctext", async () => {
    const uid = await automationUser(pool);
    if (uid) await runPython(["doctext"], uid);
  });
}
