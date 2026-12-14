import { db } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import { NOTIFICATION_KINDS } from "@/lib/notifications";
import { vapidConfig } from "@/lib/webpush";
import { markAllRead, openNotification, savePrefs } from "./actions";
import { PushCard } from "./PushCard";

export const metadata = { title: "Notifications" };

const SEV: Record<string, string> = { high: "high", warn: "med", info: "" };

export default async function Notifications(props: PageProps<"/notifications">) {
  const sp = await props.searchParams;
  const show = sp.show === "all" ? "all" : "unread";
  const d = await db(async (q) => ({
    items: await q<{ id: number; kind: string; title: string; body: string | null; severity: string; created_at: Date; read_at: Date | null }>(
      `select id, kind, title, body, severity, created_at, read_at from notifications
        where ($1 = 'all' or read_at is null) order by created_at desc limit 300`, [show]),
    unread: (await q<{ n: number }>("select count(*)::int n from notifications where read_at is null"))[0].n,
    prefs: await q<{ kind: string; in_app: boolean; email: boolean; push: boolean }>(
      "select kind, in_app, email_since is not null as email, push from notification_prefs",
    ),
    pushCount: (await q<{ n: number }>("select count(*)::int n from push_subscriptions where user_id = app.uid() and active"))[0].n,
  }));
  const off = new Set(d.prefs.filter((p) => !p.in_app).map((p) => p.kind));
  const emailOn = new Set(d.prefs.filter((p) => p.email).map((p) => p.kind));
  const pushOn = new Set(d.prefs.filter((p) => p.push).map((p) => p.kind));
  const vapid = vapidConfig();
  return (
    <>
      <LiveRefresh topics={["notifications"]} />
      <PageHeader title="Notifications" showFilters={false}>
        {d.unread > 0 && <form action={markAllRead}><button>Mark all read</button></form>}
      </PageHeader>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">
          <a href="/notifications" className={show === "unread" ? "on" : ""}>Unread ({d.unread})</a>
          <a href="/notifications?show=all" className={show === "all" ? "on" : ""}>All</a>
        </div>
      </div>
      <div className="grid g2" style={{ gridTemplateColumns: "minmax(0,2fr) minmax(260px,1fr)" }}>
        <div className="panel">
          {d.items.length === 0 ? <div className="empty"><b>All caught up</b>New reminders and warnings show up here as they happen.</div> : (
            <div className="stack" style={{ gap: 0 }}>
              {d.items.map((n) => (
                <form key={n.id} action={openNotification.bind(null, n.id)} className="notif-row">
                  <button className={`notif ${n.read_at ? "read" : ""}`}>
                    <span className={`badge ${SEV[n.severity] ?? ""}`}>{n.severity === "high" ? "Urgent" : n.severity === "warn" ? "Check" : "Info"}</span>
                    <span className="notif-text"><b>{n.title}</b>{n.body && <span className="small muted"> · {n.body}</span>}</span>
                    <span className="small faint" style={{ whiteSpace: "nowrap" }}>{dateTime(n.created_at)}</span>
                  </button>
                </form>
              ))}
            </div>
          )}
        </div>
        <div>
          <PushCard configured={Boolean(vapid)} publicKey={vapid?.publicKey ?? null} initialCount={d.pushCount} />
          <div className="panel">
            <h2>What to notify me about</h2>
            <p className="small muted">You only get notifications your role can see. Email copies go only to your sign-in address from the company mailbox.</p>
            <form action={savePrefs} className="stack mt">
              <table className="small">
                <thead>
                  <tr>
                    <th>Kind</th>
                    <th style={{ textAlign: "center" }}>In-app</th>
                    <th style={{ textAlign: "center" }}>Email</th>
                    <th style={{ textAlign: "center" }}>Push</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(NOTIFICATION_KINDS).map(([k, label]) => (
                    <tr key={k}>
                      <td>{label}</td>
                      <td style={{ textAlign: "center" }}>
                        <input type="checkbox" name={`k_${k}`} defaultChecked={!off.has(k)} aria-label={`${label} in-app`} />
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <input type="checkbox" name={`e_${k}`} defaultChecked={emailOn.has(k)} aria-label={`${label} email`} />
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <input type="checkbox" name={`p_${k}`} defaultChecked={pushOn.has(k)} aria-label={`${label} push`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button className="primary">Save preferences</button>
            </form>
          </div>
        </div>
      </div>
    </>
  );
}
