import Link from "next/link";
import { db } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { addMailbox, retryOutboundEmail, toggleMailbox } from "./actions";

export const metadata = { title: "Email" };

export default async function EmailSettings(props: PageProps<"/admin/email">) {
  const sp = await props.searchParams;
  const d = await db(async (q) => ({
    boxes: await q<{ id: number; address: string; active: boolean; last_checked_at: Date | null; last_error: string | null; last_uid: number }>(
      "select id, address, active, last_checked_at, last_error, last_uid from mailboxes order by address",
    ),
    outbound: await q<{ id: number; recipient: string; kind: string; subject: string; status: string; attempts: number; sent_at: Date | null; last_error: string | null; created_at: Date }>(
      "select id, recipient, kind, subject, status, attempts, sent_at, last_error, created_at from outbound_emails order by id desc limit 20",
    ),
  }), "settings.edit", "settings.manage");
  const { boxes, outbound } = d;
  return (
    <>
      <PageHeader title="Email (Gmail)" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}><Link href="/admin">Admin</Link> / Mailboxes ABN reads for rate confirmations, paperwork and payments.</p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      <div className="grid g2">
        <div className="panel">
          <h2>Mailboxes</h2>
          {boxes.length === 0 ? <p className="muted small">None yet.</p> : (
            <table className="mt"><tbody>{boxes.map((b) => (
              <tr key={b.id}>
                <td><b>{b.address}</b><div className="small muted">{b.last_checked_at ? `checked ${dateTime(b.last_checked_at)}` : "not checked yet"}{b.last_error ? "" : b.last_uid ? " · OK" : ""}</div>
                  {b.last_error && <div className="small neg">{b.last_error}</div>}</td>
                <td>{b.active ? <span className="badge ok">on</span> : <span className="badge">off</span>}</td>
                <td><form action={toggleMailbox.bind(null, b.id, !b.active)}><button className="small">{b.active ? "Turn off" : "Turn on"}</button></form></td>
              </tr>))}</tbody></table>
          )}
        </div>
        <div className="panel">
          <h2>Add a Gmail mailbox</h2>
          <ol className="small muted">
            <li>In that Google account: turn on 2-Step Verification.</li>
            <li>Google Account → Security → App passwords → create one named “ABN”.</li>
            <li>Paste the 16-letter password here. ABN can use it but never shows it again (not even to you or ABN AI).</li>
          </ol>
          <form action={addMailbox} className="stack mt">
            <input name="address" type="email" placeholder="dispatch@gmail.com" aria-label="Gmail address" required />
            <input name="app_password" type="password" placeholder="App password (16 letters)" aria-label="App password" autoComplete="new-password" required />
            <button className="primary">Save mailbox</button>
          </form>
          <p className="small faint mt">ABN only reads: mail stays unread and unchanged in Gmail. Each email is downloaded once.</p>
        </div>
      </div>
      <div className="panel mt">
        <div className="panel-head">
          <h2>Outbound email queue</h2>
          <span className="muted small">Invite links, password resets, and notifications sent through your Gmail mailbox</span>
        </div>
        {outbound.length === 0 ? <p className="muted small">No outbound emails queued yet.</p> : (
          <div className="table-wrap mt">
            <table>
              <thead><tr><th>To</th><th>Kind</th><th>Subject</th><th>Status</th><th>Time</th><th></th></tr></thead>
              <tbody>
                {outbound.map((o) => (
                  <tr key={o.id}>
                    <td className="mono small">{o.recipient}</td>
                    <td><span className="badge">{o.kind}</span></td>
                    <td>{o.subject}{o.last_error && <div className="small neg">{o.last_error}</div>}</td>
                    <td><span className={`badge ${o.status === "sent" ? "ok" : o.status === "failed" ? "high" : "warn"}`}>{o.status}</span></td>
                    <td className="small muted">{dateTime(o.sent_at ?? o.created_at)}</td>
                    <td>{o.status === "failed" && <form action={retryOutboundEmail.bind(null, o.id)}><button className="small">Retry</button></form>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
