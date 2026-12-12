import Link from "next/link";
import { db, has } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { checkEmailNow } from "./actions";

export const metadata = { title: "AI inbox" };

const KIND: Record<string, [string, string]> = { load_draft: ["New load", "info"], document: ["Paperwork", "ok"], payment: ["Payment", "med"], other: ["Other", ""] };

export default async function Inbox(props: PageProps<"/inbox">) {
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" ? sp.status : "new";
  const d = await db(async (q, u) => ({
    u,
    items: await q<{ id: number; kind: string; doc_kind: string | null; title: string; source: string; status: string; created_at: Date;
      checks: { ok: boolean }[]; from_addr: string | null; subject: string | null; result_load_id: number | null }>(
      `select i.id, i.kind, i.doc_kind, i.title, i.source, i.status, i.created_at, i.checks, e.from_addr, e.subject, i.result_load_id
         from ai_inbox i left join email_messages e on e.id = i.email_id
        where ($1 = 'all' or i.status = $1) order by i.created_at desc limit 200`, [status]),
    counts: await q<{ status: string; n: number }>("select status, count(*)::int n from ai_inbox group by 1"),
    mail: (await q<{ n: number; last: Date | null; errors: number }>(
      "select count(*)::int n, max(created_at) last, count(*) filter (where status = 'error')::int errors from email_messages"))[0],
  }), "dispatch.view", "finance.view");
  const c = (k: string) => d.counts.find((x) => x.status === k)?.n ?? 0;
  const gmail = Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
  return (
    <>
      <PageHeader title="AI inbox" showFilters={false}>
        {gmail && has(d.u, "dispatch.edit", "finance.edit") && <form action={checkEmailNow}><button>Check email now</button></form>}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}>Rate confirmations, paperwork and payments the AI read from email and uploads. Nothing becomes real until someone approves it here.</p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {!gmail && <div className="notice" style={{ marginBottom: 12 }}>Gmail isn&apos;t connected yet. Once it is, broker emails are read every 2 minutes. Until then, use <b>Read with AI</b> on any uploaded document.</div>}
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">
          {[["new", `To review (${c("new")})`], ["approved", `Approved (${c("approved")})`], ["rejected", `Rejected (${c("rejected")})`], ["error", "Errors"], ["all", "All"]].map(([k, l]) =>
            <a key={k} href={`/inbox?status=${k}`} className={status === k ? "on" : ""}>{l}</a>)}
        </div>
        <span className="spacer" />
        <span className="small muted">{d.mail.n} emails seen{d.mail.last ? ` · last ${dateTime(d.mail.last)}` : ""}{d.mail.errors ? ` · ${d.mail.errors} couldn't be read` : ""}</span>
      </div>
      <div className="panel">
        {d.items.length === 0 ? <div className="empty"><b>Nothing {status === "new" ? "to review" : "here"}</b>New rate confirmations and paperwork will appear here.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Type</th><th>What the AI found</th><th>From</th><th>Checks</th><th>Received</th><th /></tr></thead>
            <tbody>{d.items.map((i) => {
              const failed = (i.checks ?? []).filter((x) => !x.ok).length;
              const [label, tone] = KIND[i.kind] ?? [i.kind, ""];
              return (
                <tr key={i.id}>
                  <td><span className={`badge ${tone}`}>{label}</span></td>
                  <td><Link href={`/inbox/${i.id}`}>{i.title}</Link></td>
                  <td className="small muted">{i.source === "email" ? (i.from_addr ?? "email") : i.source}{i.subject ? <div className="faint">{i.subject}</div> : null}</td>
                  <td>{failed ? <span className="badge warn">{failed} to check</span> : <span className="badge ok">all passed</span>}</td>
                  <td className="small">{dateTime(i.created_at)}</td>
                  <td className="small">{i.result_load_id ? <Link href={`/dispatch/loads/${i.result_load_id}`}>load →</Link> : i.status !== "new" ? i.status : ""}</td>
                </tr>);
            })}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
