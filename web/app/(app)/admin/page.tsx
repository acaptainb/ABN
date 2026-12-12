import Link from "next/link";
import { requireUser, has, type Perm } from "@/lib/auth";
import { SECTIONS, secPerms } from "@/lib/admin-config";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Admin" };

export default async function AdminHome() {
  const u = await requireUser(...([...new Set(SECTIONS.map((s) => secPerms(s).view))] as Perm[]));
  const visible = SECTIONS.filter((s) => has(u, secPerms(s).view as Perm, secPerms(s).edit as Perm));
  const groups = ["Fleet", "Money", "System"] as const;
  return (
    <>
      <PageHeader title="Admin panel" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}>{u.orgName} · signed in as {u.roleName}. You see the sections your role allows.</p>
      <div className="stack">
        {groups.map((g) => (
          <section key={g}>
            <h3 style={{ margin: "6px 0 10px" }}>{g}</h3>
            <div className="grid g3">
              {visible.filter((s) => s.group === g).map((s) => (
                <Link key={s.key} href={`/admin/${s.key}`} className="panel" style={{ color: "var(--text)", textDecoration: "none" }}>
                  <h2>{s.title}</h2>
                  <p className="muted small" style={{ marginBottom: 0 }}>{s.description}</p>
                </Link>
              ))}
            </div>
          </section>
        ))}
        <section>
          <h3 style={{ margin: "6px 0 10px" }}>Routines</h3>
          <div className="grid g3">
            <Link href="/admin/close-month" className="panel" style={{ color: "var(--text)" }}><h2>Close a month</h2><p className="muted small">Lock a month after the month-close checklist. Later corrections show as adjustments.</p></Link>
            <Link href="/admin/rules-test" className="panel" style={{ color: "var(--text)" }}><h2>Test a rule</h2><p className="muted small">Paste a bank description and see which categorization rule matches.</p></Link>
            <Link href="/admin/email" className="panel" style={{ color: "var(--text)" }}><h2>Email (Gmail)</h2><p className="muted small">Company mailboxes ABN reads for rate cons, paperwork and payments.</p></Link>
            <Link href="/admin/audit" className="panel" style={{ color: "var(--text)" }}><h2>Audit log</h2><p className="muted small">Every change to master data, categories and settlements, with before and after.</p></Link>
          </div>
        </section>
      </div>
    </>
  );
}
