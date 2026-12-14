import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";
import { monthLabel, dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Close a month" };

async function lockMonth(fd: FormData) {
  "use server";
  const m = String(fd.get("month") ?? "");
  if (!/^\d{4}-\d{2}$/.test(m)) redirect("/admin/close-month?error=Pick+a+month");
  try {
    await db(async (q, u) => { await q("insert into month_locks (month, locked_by) values ($1, $2) on conflict do nothing", [`${m}-01`, u.id]); }, "finance.manage");
  } catch (e) {
    rethrowNext(e);
    redirect(`/admin/close-month?m=${encodeURIComponent(m)}&error=${encodeURIComponent((e as Error).message.split("\n")[0])}`);
  }
  revalidatePath("/admin/close-month");
  redirect(`/admin/close-month?m=${encodeURIComponent(m)}&saved=1`);
}

export default async function CloseMonth(props: PageProps<"/admin/close-month">) {
  const sp = await props.searchParams;
  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const m = typeof sp.m === "string" ? sp.m : `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, "0")}`;
  const d = await db(async (q) => {
    const start = `${m}-01`;
    const [c] = await q<{ uncategorized: number; unassigned: number; unverified: number; open_alerts: number; unmatched: number; banks: number; banks_imported: number; eld: number; target: number }>(
      `select (select count(*)::int from q_uncategorized_bank where posted_date between $1 and ($1::date + interval '1 month' - interval '1 day')) uncategorized,
              (select count(*)::int from q_unassigned_fuel where ts >= $1 and ts < $1::date + interval '1 month') unassigned,
              (select count(*)::int from valid_loads where pu_date between $1 and ($1::date + interval '1 month' - interval '1 day') and coalesce(load_count_in_trip,1) > 1 and not rate_verified) unverified,
              (select count(*)::int from alerts where status = 'open' and period_start between $1 and ($1::date + interval '1 month' - interval '1 day')) open_alerts,
              (select count(*)::int from q_unmatched_loads where pu_date between $1 and ($1::date + interval '1 month' - interval '1 day')) unmatched,
              (select count(*)::int from bank_accounts where active and is_business) banks,
              (select count(distinct account_id)::int from bank_tx where posted_date between $1 and ($1::date + interval '1 month' - interval '1 day')) banks_imported,
              (select count(*)::int from eld_miles where period_start >= $1 and period_start < $1::date + interval '1 month') eld,
              (select count(*)::int from profit_targets where month = ($1::date + interval '1 month')::date) target`, [start]);
    const locks = await q<{ month: string; locked_at: Date; name: string | null }>("select l.month::text, l.locked_at, us.name from month_locks l left join users us on us.id = l.locked_by order by l.month desc");
    return { c, locks };
  }, "finance.view");
  const checks: [string, boolean, string][] = [
    ["Every business account has a statement imported", d.c.banks > 0 && d.c.banks_imported >= d.c.banks, `${d.c.banks_imported} of ${d.c.banks} accounts`],
    ["Uncategorized queue is empty", d.c.uncategorized === 0, `${d.c.uncategorized} left`],
    ["All fuel matched to trucks", d.c.unassigned === 0, `${d.c.unassigned} unassigned`],
    ["Multi-load trips verified against invoices", d.c.unverified === 0, `${d.c.unverified} unverified`],
    ["Every load has a truck and driver", d.c.unmatched === 0, `${d.c.unmatched} unmatched`],
    ["ELD mileage imported", d.c.eld > 0, d.c.eld ? "yes" : "missing"],
    ["No open alerts without a note", d.c.open_alerts === 0, `${d.c.open_alerts} open`],
    ["Next month's profit target is set", d.c.target > 0, d.c.target ? "set" : "not set"],
  ];
  const locked = d.locks.some((l) => l.month.startsWith(m));
  return (
    <>
      <PageHeader title={`Close ${monthLabel(`${m}-01`)}`} showFilters={false}>
        <form className="row"><input type="month" name="m" defaultValue={m} /><button className="small">Check</button></form>
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}><Link href="/admin">Admin</Link> / Month-close checklist (~1 hour). After locking, corrections show as adjustments.</p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>Month locked.</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      <div className="grid g-wide">
        <div className="panel">
          <table><tbody>{checks.map(([label, ok, detail]) => (
            <tr key={label}><td>{ok ? <span className="badge ok">✓</span> : <span className="badge warn">!</span>}</td><td>{label}</td><td className="muted small">{detail}</td></tr>))}</tbody></table>
          <form action={lockMonth} className="row mt"><input type="hidden" name="month" value={m} />
            <button className="primary" disabled={locked}>{locked ? "Already locked" : "Lock month"}</button>
            {!checks.every((c) => c[1]) && !locked && <span className="small muted">You can lock with open items, but they&apos;ll stay visible.</span>}
          </form>
        </div>
        <div className="panel"><h2>Locked months</h2>
          {d.locks.length === 0 ? <p className="muted">None yet.</p> : <table className="mt"><tbody>{d.locks.map((l) => <tr key={l.month}><td>{monthLabel(l.month)}</td><td className="muted small">{l.name} · {dateTime(l.locked_at)}</td></tr>)}</tbody></table>}
        </div>
      </div>
    </>
  );
}
