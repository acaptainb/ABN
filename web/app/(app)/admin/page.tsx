import Link from "next/link";
import { db, has, type Perm } from "@/lib/auth";
import { SECTIONS, secPerms } from "@/lib/admin-config";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Admin" };

export default async function AdminHome() {
  const { u, beats } = await db(async (q, user) => ({
    u: user,
    beats: has(user, "settings.view", "settings.manage")
      ? await q<{ worker: string; beat_at: Date; status: string }>(
          "select worker, beat_at, status from worker_heartbeats order by worker",
        )
      : [],
  }), ...([...new Set(SECTIONS.map((s) => secPerms(s).view))] as Perm[]));

  const visible = SECTIONS.filter((s) => has(u, secPerms(s).view as Perm, secPerms(s).edit as Perm));
  const canFleetList =
    has(u, "fleet.create", "fleet.edit") && has(u, "drivers.create", "drivers.edit") && has(u, "settlements.edit");
  const groups = ["Fleet", "Money", "System"] as const;
  return (
    <>
      <PageHeader title="Admin panel" showFilters={false} />
      <p className="muted small" style={{ marginTop: -8, marginBottom: 14 }}>
        {u.orgName} · signed in as <span className="text-zinc-200">{u.roleName}</span>. You see the sections your role allows.
      </p>
      {beats.length > 0 && (
        <div className="panel mb-4 flex flex-wrap items-center gap-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Workers</span>
          {beats.map((b) => (
            <span key={b.worker} className={`badge font-mono ${b.status === "ok" ? "ok" : "high"}`}>
              {b.worker}: {b.status} · {dateTime(b.beat_at)}
            </span>
          ))}
        </div>
      )}
      <div className="stack">
        {groups.map((g) => (
          <section key={g}>
            <h3 style={{ margin: "6px 0 10px" }}>{g}</h3>
            <div className="grid g3">
              {g === "Fleet" && canFleetList && (
                <Link href="/admin/fleet-list" className="panel hover:bg-[#18181B] transition-colors">
                  <h2>Load fleet list</h2>
                  <p className="muted small mt-1" style={{ marginBottom: 0 }}>
                    Upload one Excel file with all trucks, drivers, pay and trailers.
                  </p>
                </Link>
              )}
              {visible.filter((s) => s.group === g).map((s) => (
                <Link key={s.key} href={`/admin/${s.key}`} className="panel hover:bg-[#18181B] transition-colors">
                  <h2>{s.title}</h2>
                  <p className="muted small mt-1" style={{ marginBottom: 0 }}>{s.description}</p>
                </Link>
              ))}
            </div>
          </section>
        ))}
        <section>
          <h3 style={{ margin: "6px 0 10px" }}>Routines</h3>
          <div className="grid g3">
            <Link href="/admin/close-month" className="panel hover:bg-[#18181B] transition-colors">
              <h2>Close a month</h2>
              <p className="muted small mt-1">Lock a month after the month-close checklist. Later corrections show as adjustments.</p>
            </Link>
            <Link href="/admin/rules-test" className="panel hover:bg-[#18181B] transition-colors">
              <h2>Test a rule</h2>
              <p className="muted small mt-1">Paste a bank description and see which categorization rule matches.</p>
            </Link>
            <Link href="/admin/email" className="panel hover:bg-[#18181B] transition-colors">
              <h2>Email (Gmail)</h2>
              <p className="muted small mt-1">Company mailboxes ABN reads for rate cons, paperwork and payments.</p>
            </Link>
            {has(u, "settings.view", "settings.edit", "settings.manage") && (
              <Link href="/admin/samsara" className="panel hover:bg-[#18181B] transition-colors">
                <h2>Samsara (ELD &amp; GPS)</h2>
                <p className="muted small mt-1">Connect your Samsara read-only token and match trucks and drivers.</p>
              </Link>
            )}
            <Link href="/admin/preferences" className="panel hover:bg-[#18181B] transition-colors">
              <h2>Preferences &amp; thresholds</h2>
              <p className="muted small mt-1">Company time zone, pay week, overhead split, geofence radius and detention free time.</p>
            </Link>
            <Link href="/admin/audit" className="panel hover:bg-[#18181B] transition-colors">
              <h2>Audit log</h2>
              <p className="muted small mt-1">Every change to master data, categories and settlements, with before and after.</p>
            </Link>
            <Link href="/admin/website" className="panel hover:bg-[#18181B] transition-colors">
              <h2>Public website &amp; recruiting</h2>
              <p className="muted small mt-1">Public carrier page, quote inquiry inbox, and online driver applications.</p>
            </Link>
          </div>
        </section>
      </div>
    </>
  );
}
