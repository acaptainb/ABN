import { Pool } from "pg";
import { sendWebPush, vapidConfig } from "../lib/webpush.ts";

type DeliveryRow = {
  notification_id: string | number;
  org_id: string | number;
  user_id: string | number;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  severity: string;
  sub_id: string | number;
  endpoint: string;
  p256dh: string;
  auth: string;
};

async function main() {
  if (!vapidConfig()) return;
  const conn = (process.env.DATABASE_URL || process.env.ABN_BACKUP_DATABASE_URL || "").trim();
  if (!conn) return;

  const pool = new Pool({ connectionString: conn, max: 2 });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.worker', '1', true)");
    const { rows } = await client.query<DeliveryRow>("select * from app.pending_push_deliveries(100)");

    const byNotif = new Map<string, DeliveryRow[]>();
    for (const r of rows) {
      const k = String(r.notification_id);
      const list = byNotif.get(k);
      if (list) list.push(r);
      else byNotif.set(k, [r]);
    }

    let sentCount = 0;
    for (const [notifId, targets] of byNotif) {
      const first = targets[0];
      let anyOk = false;
      let anyTransient = false;
      for (const t of targets) {
        try {
          const res = await sendWebPush(
            { endpoint: t.endpoint, p256dh: t.p256dh, auth: t.auth },
            {
              title: first.title,
              body: first.body || first.kind,
              link: first.link || "/notifications",
            },
          );
          await client.query("select app.mark_push_sub_result($1, $2, $3, $4)", [
            Number(t.sub_id),
            res.ok,
            Boolean(res.gone),
            res.error ?? null,
          ]);
          if (res.ok) anyOk = true;
          else if (!res.gone) anyTransient = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await client.query("select app.mark_push_sub_result($1, false, false, $2)", [Number(t.sub_id), msg.slice(0, 500)]);
          anyTransient = true;
        }
      }
      if (anyOk || !anyTransient) {
        await client.query("select app.mark_push_sent($1)", [Number(notifId)]);
        if (anyOk) sentCount += 1;
      }
    }

    await client.query("commit");
    if (byNotif.size > 0) {
      process.stdout.write(`[dispatch-push] processed=${byNotif.size} delivered=${sentCount}\n`);
    }
  } catch (err) {
    await client.query("rollback").catch(() => {});
    process.stderr.write(`[dispatch-push] error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

void main();
