import Link from "next/link";
import { db } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { AuditTable, type AuditRow } from "./AuditTable";

export const metadata = { title: "Audit log" };

export default async function Audit(props: PageProps<"/admin/audit">) {
  const sp = await props.searchParams;
  const table = typeof sp.t === "string" ? sp.t : "";
  const rows = await db((q) => q<Omit<AuditRow, "ts"> & { ts: Date }>(
    `select a.id, a.ts, us.name, a.table_name, a.row_id, a.action, a.before, a.after from audit_log a left join users us on us.id = a.user_id
      where ($1 = '' or a.table_name = $1) order by a.ts desc limit 300`, [table]), "settings.view", "employees.manage");
  const serialized: AuditRow[] = rows.map((r) => ({ ...r, ts: r.ts.toISOString() }));

  return (
    <>
      <PageHeader title="Audit log" showFilters={false} />
      <p className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
        <Link href="/admin">Admin</Link> / Latest 300 changes{table && ` to ${table}`}.{" "}
        {table && <Link href="/admin/audit">Show all</Link>}
      </p>
      <div className="seg" style={{ marginBottom: 12 }}>
        <Link href="/admin/audit" className={!table ? "on" : ""}>All</Link>
        <Link href="/admin/audit?t=exports" className={table === "exports" ? "on" : ""}>Exports &amp; downloads</Link>
        <Link href="/admin/audit?t=settlements" className={table === "settlements" ? "on" : ""}>Settlements</Link>
        <Link href="/admin/audit?t=users" className={table === "users" ? "on" : ""}>Users</Link>
        <Link href="/admin/audit?t=ai_inbox" className={table === "ai_inbox" ? "on" : ""}>AI inbox</Link>
      </div>
      <div className="panel">
        <AuditTable rows={serialized} />
      </div>
    </>
  );
}
