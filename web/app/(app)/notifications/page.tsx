import { db } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import { NOTIFICATION_KINDS } from "@/lib/notifications";
import { markAllRead, openNotification, savePrefs } from "./actions";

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
    prefs: await q<{ kind: string; in_app: boolean }>("select kind, in_app from notification_prefs"),
  }));
  const off = new Set(d.prefs.filter((p) => !p.in_app).map((p) => p.kind));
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
        <div className="panel">
          <h2>What to notify me about</h2>
          <p className="small muted">You only get notifications your role can see. Turning one off here affects only you.</p>
          <form action={savePrefs} className="stack mt">
            {Object.entries(NOTIFICATION_KINDS).map(([k, label]) => (
              <label key={k} className="check small"><input type="checkbox" name={`k_${k}`} defaultChecked={!off.has(k)} /> {label}</label>
            ))}
            <button className="primary">Save</button>
          </form>
          <p className="small faint mt">Phone push, email and Telegram delivery come next.</p>
        </div>
      </div>
    </>
  );
}
