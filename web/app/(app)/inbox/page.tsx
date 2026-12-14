import Link from "next/link";
import { db, has } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { checkEmailNow, retryJob } from "./actions";
import { LiveRefresh } from "@/components/Live";
import { InboxTable, type InboxRow } from "./InboxTable";

export const metadata = { title: "AI inbox" };

export default async function Inbox(props: PageProps<"/inbox">) {
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" ? sp.status : "new";
  const d = await db(async (q, u) => ({
    u,
    items: await q<Omit<InboxRow, "created_at"> & { created_at: Date }>(
      `select i.id, i.kind, i.doc_kind, i.title, i.source, i.status, i.created_at, i.checks, e.from_addr, e.subject, i.result_load_id,
              i.proposal_type, i.ocr_engine, i.blur_score::float8, i.fmcsa_check->>'status' fmcsa_status
         from ai_inbox i left join email_messages e on e.id = i.email_id
        where ($1 = 'all' or i.status = $1) order by i.created_at desc limit 200`, [status]),
    counts: await q<{ status: string; n: number }>("select status, count(*)::int n from ai_inbox group by 1"),
    mail: (await q<{ n: number; last: Date | null; errors: number }>(
      "select count(*)::int n, max(created_at) last, count(*) filter (where status = 'error')::int errors from email_messages"))[0],
    queue: (await q<{ waiting: number; running: string | null }>(
      `select count(*) filter (where status = 'queued')::int waiting,
              max(case when status = 'running' and kind <> 'chat' then kind end) running from ai_jobs where status in ('queued','running')`))[0],
    mailboxes: (await q<{ n: number }>("select count(*)::int n from mailboxes where active"))[0].n,
    failed: status === "error" ? await q<{ kind: "read_email" | "read_doc"; ref: number; label: string; error: string | null; at: Date }>(
      `select 'read_email' kind, e.id ref, coalesce(e.subject, '(no subject)') || ' — ' || coalesce(e.from_addr, '') label, e.error, e.created_at at
         from email_messages e where e.status = 'error'
       union all
       select distinct on (j.payload->>'document_id') 'read_doc', (j.payload->>'document_id')::bigint, coalesce(d.title, 'Document'), j.error, j.finished_at
         from ai_jobs j left join documents d on d.id = (j.payload->>'document_id')::bigint
        where j.kind = 'read_doc' and j.status = 'error'
          and not exists (select 1 from ai_jobs k where k.kind = 'read_doc' and k.payload = j.payload and k.id > j.id and k.status <> 'error')
       order by at desc limit 100`) : [],
  }), "dispatch.view", "finance.view");
  const c = (k: string) => d.counts.find((x) => x.status === k)?.n ?? 0;
  const gmail = d.mailboxes > 0 || Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
  const serialized: InboxRow[] = d.items.map((i) => ({ ...i, created_at: i.created_at.toISOString() }));

  return (
    <>
      <LiveRefresh topics={["inbox"]} wait={1500} />
      <PageHeader title="AI inbox" showFilters={false}>
        {gmail && has(d.u, "dispatch.edit", "finance.edit") && <form action={checkEmailNow}><button>Check email now</button></form>}
      </PageHeader>
      <p className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
        Rate confirmations, paperwork and payments the AI read from email and uploads. Nothing becomes real until someone approves it here.
      </p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {!gmail && (
        <div className="notice" style={{ marginBottom: 12 }}>
          Gmail isn&apos;t connected yet (<Link href="/admin">Admin → Email</Link>). Until then, use <b>Read with AI</b> on any uploaded document.
        </div>
      )}
      {(d.queue.waiting > 0 || d.queue.running) && (
        <div className="notice small" style={{ marginBottom: 12 }}>
          Local AI is {d.queue.running ? `reading (${d.queue.running === "read_email" ? "an email" : "a document"})` : "starting"}
          {d.queue.waiting ? ` · ${d.queue.waiting} waiting` : ""}. New items appear automatically.
        </div>
      )}
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">
          {[["new", `To review (${c("new")})`], ["approved", `Approved (${c("approved")})`], ["rejected", `Rejected (${c("rejected")})`], ["error", "Errors"], ["all", "All"]].map(([k, l]) =>
            <Link key={k} href={`/inbox?status=${k}`} className={status === k ? "on" : ""}>{l}</Link>)}
        </div>
        <span className="spacer" />
        <span className="small muted font-mono">
          {d.mail.n} emails seen{d.mail.last ? ` · last ${dateTime(d.mail.last)}` : ""}{d.mail.errors ? ` · ${d.mail.errors} errors` : ""}
        </span>
      </div>
      <div className="panel">
        {status === "error" && d.failed.length > 0 && (
          <table style={{ marginBottom: 16 }}>
            <thead><tr><th>Couldn&apos;t read</th><th>Why</th><th /></tr></thead>
            <tbody>{d.failed.map((f) => (
              <tr key={`${f.kind}${f.ref}`}>
                <td>{f.kind === "read_email" ? "Email: " : "Document: "}{f.label}</td>
                <td className="small muted">{f.error ?? "—"}</td>
                <td><form action={retryJob.bind(null, f.kind, f.ref)}><button className="small">Retry</button></form></td>
              </tr>))}
            </tbody>
          </table>
        )}
        <InboxTable items={serialized} />
      </div>
    </>
  );
}
