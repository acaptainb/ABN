import Link from "next/link";
import { db } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Audit log" };

export default async function Audit(props: PageProps<"/admin/audit">) {
  const sp = await props.searchParams;
  const table = typeof sp.t === "string" ? sp.t : "";
  const rows = await db((q) => q<{ id: number; ts: Date; name: string | null; table_name: string; row_id: number; action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>(
    `select a.id, a.ts, us.name, a.table_name, a.row_id, a.action, a.before, a.after from audit_log a left join users us on us.id = a.user_id
      where ($1 = '' or a.table_name = $1) order by a.ts desc limit 300`, [table]), "settings.view", "employees.manage");
  return (
    <>
      <PageHeader title="Audit log" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}><Link href="/admin">Admin</Link> / Latest 300 changes{table && ` to ${table}`}. {table && <Link href="/admin/audit">Show all</Link>}</p>
      <div className="panel table-wrap">
        <table><thead><tr><th>When</th><th>Who</th><th>Table</th><th>Row</th><th>Action</th><th>Changed</th></tr></thead>
          <tbody>{rows.map((r) => {
            const keys = r.after && r.before ? Object.keys(r.after).filter((k) => !["updated_at", "updated_by"].includes(k) && JSON.stringify(r.after![k]) !== JSON.stringify(r.before![k])) : [];
            return (
              <tr key={r.id}><td className="small">{dateTime(r.ts)}</td><td>{r.name ?? "system"}</td><td><Link href={`/admin/audit?t=${r.table_name}`}>{r.table_name}</Link></td>
                <td className="num">{r.row_id}</td><td>{r.action}</td>
                <td className="mono small">{r.action === "update" ? keys.map((k) => `${k}: ${JSON.stringify(r.before![k])} → ${JSON.stringify(r.after![k])}`).join("; ") : ""}</td></tr>);
          })}</tbody></table>
      </div>
    </>
  );
}
