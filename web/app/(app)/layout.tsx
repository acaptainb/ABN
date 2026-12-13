import { Suspense } from "react";
import { db, has } from "@/lib/auth";
import { Sidebar } from "@/components/Sidebar";
import { AppBar } from "@/components/AppBar";
import { CommandBar } from "@/components/CommandBar";
import { LiveProvider, LiveRefresh } from "@/components/Live";
import { logout } from "../(auth)/actions";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const data = await db(async (q, u) => {
    const fresh = await q<{ source: string; latest_date: string | null; stale: boolean }>(
      "select source, latest_date::text, coalesce(latest_date < current_date - 10, true) stale from data_freshness");
    const counts: Record<string, number> = {};
    if (has(u, "alerts.view")) counts["/alerts"] = (await q<{ n: number }>("select count(*)::int n from alerts where status = 'open'"))[0].n;
    if (has(u, "finance.view")) counts["/expenses"] = (await q<{ n: number }>("select count(*)::int n from q_uncategorized_bank"))[0].n;
    if (has(u, "dispatch.view", "finance.view")) counts["/inbox"] = (await q<{ n: number }>("select n from ai_inbox_open"))[0].n;
    if (has(u, "fleet.view")) counts["/fuel"] = (await q<{ n: number }>("select count(*)::int n from q_unassigned_fuel"))[0].n;
    const unread = (await q<{ n: number }>("select count(*)::int n from notifications where read_at is null"))[0].n;
    return { u, fresh, counts, unread };
  });
  const freshness = data.fresh.map((f) => ({ source: f.source, latest: f.latest_date, stale: f.stale }));
  const perms = data.u.isOwner ? ["*"] : data.u.perms;
  return (
    <LiveProvider>
      <LiveRefresh topics={["notifications", "alerts", "inbox"]} wait={1500} />
      <CommandBar perms={perms} />
      <div className="shell">
        <Suspense>
          <Sidebar perms={perms} roleName={data.u.roleName} orgName={data.u.orgName} name={data.u.name} counts={data.counts} freshness={freshness} logout={logout} />
        </Suspense>
        <main className="main">
          <Suspense><AppBar name={data.u.name} roleName={data.u.roleName} unread={data.unread} demo={process.env.ABN_DEMO === "1"} /></Suspense>
          {children}
        </main>
      </div>
    </LiveProvider>
  );
}
