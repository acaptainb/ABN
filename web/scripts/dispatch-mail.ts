import { Pool } from "pg";
import { sendSmtpMail } from "../lib/smtp.ts";

type ClaimedEmail = {
  id: string | number;
  org_id: string | number;
  recipient: string;
  kind: string;
  subject: string;
  body_text: string;
  mailbox_address: string;
  imap_host: string | null;
  app_password: string;
};

async function main() {
  const conn = (process.env.DATABASE_URL || process.env.ABN_BACKUP_DATABASE_URL || "").trim();
  if (!conn) return;

  const pool = new Pool({ connectionString: conn, max: 2 });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.worker', '1', true)");
    const { rows } = await client.query<ClaimedEmail>("select * from app.claim_outbound_emails(20)");

    let sent = 0;
    for (const row of rows) {
      try {
        await sendSmtpMail({
          from: row.mailbox_address,
          to: row.recipient,
          subject: row.subject,
          text: row.body_text,
          appPassword: row.app_password,
          imapHost: row.imap_host,
        });
        await client.query("select app.mark_outbound_email($1, true, null)", [Number(row.id)]);
        sent += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await client.query("select app.mark_outbound_email($1, false, $2)", [Number(row.id), msg.slice(0, 500)]);
      }
    }

    await client.query("commit");
    if (rows.length > 0) {
      process.stdout.write(`[dispatch-mail] claimed=${rows.length} sent=${sent}\n`);
    }
  } catch (err) {
    await client.query("rollback").catch(() => {});
    process.stderr.write(`[dispatch-mail] error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

void main();
