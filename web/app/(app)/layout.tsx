import { Suspense } from "react";
import { db } from "@/lib/auth";
import { Sidebar } from "@/components/Sidebar";
import { logout } from "../(auth)/actions";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const data = await db(async (q, u) => {
    const fresh = await q<{ source: string; latest_date: string | null; stale: boolean }>(
      "select source, latest_date::text, coalesce(latest_date < current_date - 10, true) stale from data_freshness");
    const counts: Record<string, number> = {};
    if (u.role !== "viewer") {
      const [a] = await q<{ n: number }>("select count(*)::int n from alerts where status = 'open'");
      counts["/alerts"] = a.n;
    }
    const [b] = await q<{ n: number }>("select count(*)::int n from q_uncategorized_bank");
    counts["/expenses"] = b.n;
    const [f] = await q<{ n: number }>("select count(*)::int n from q_unassigned_fuel");
    counts["/fuel"] = f.n;
    return { u, fresh, counts };
  });
  const freshness = data.fresh.map((f) => ({ source: f.source, latest: f.latest_date, stale: f.stale }));
  return (
    <div className="shell">
      <Suspense>
        <Sidebar role={data.u.role} name={data.u.name} counts={data.counts} freshness={freshness} logout={logout} />
      </Suspense>
      <main className="main">{children}</main>
    </div>
  );
}
