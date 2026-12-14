import { NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser, withUserReadOnly } from "@/lib/db";
import { aiProvider } from "@/lib/ai/agent";
import { verify } from "@/lib/ai/verify";

export const maxDuration = 300;
const usd = (c: number | null) => (c == null ? null : Math.round(c) / 100);

/** Month summary: ABN computes the figures; the local model only puts them into words; the checker verifies them. */
export async function POST() {
  const u = await getUser();
  if (!u || !has(u, "dashboard.view", "reports.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { provider, model } = aiProvider();
  if (!provider) return NextResponse.json({ error: "Local AI isn't set up (OLLAMA_MODEL)." }, { status: 400 });

  const facts = await withUserReadOnly(u.id, async (q) => {
    const [m] = await q<{ cur: string; prev: string }>("select to_char(date_trunc('month', current_date), 'YYYY-MM-DD') cur, to_char(date_trunc('month', current_date) - interval '1 month', 'YYYY-MM-DD') prev");
    const tot = await q<{ month: string; revenue_cents: number; net_cents: number; loads: number; miles: number }>(
      `select to_char(month, 'YYYY-MM') as month, sum(gross_cents)::bigint revenue_cents, sum(truck_net_cents - coalesce(overhead_share_cents, 0))::bigint net_cents,
              sum(load_count)::int loads, round(sum(miles))::int miles
         from truck_month_pnl_alloc where month in ($1::date, $2::date) group by 1 order by 1`, [m.prev, m.cur]);
    const trucks = await q<{ unit_no: string; net_cents: number }>(
      "select unit_no, (truck_net_cents - coalesce(overhead_share_cents, 0))::bigint net_cents from truck_month_pnl_alloc where month = $1::date order by 2 desc", [m.cur]);
    const ins = await q<{ title: string; amount_cents: number | null; is_estimate: boolean }>(
      "select title, amount_cents, is_estimate from insights where status = 'open' order by case severity when 'high' then 0 when 'warn' then 1 else 2 end, coalesce(amount_cents, 0) desc limit 8");
    const [ar] = await q<{ overdue_cents: number; open_cents: number }>(
      "select coalesce(sum(balance_cents) filter (where due_date < current_date), 0)::bigint overdue_cents, coalesce(sum(balance_cents), 0)::bigint open_cents from invoice_balances where balance_cents > 0").catch(() => [{ overdue_cents: 0, open_cents: 0 }]);
    const [ot] = await q<{ pct: number | null; n: number }>(
      "select round(100.0 * count(*) filter (where result in ('on_time','early')) / nullif(count(result), 0), 1)::float8 pct, count(result)::int n from load_stops where arrived_at >= date_trunc('month', current_date)");
    return {
      month_so_far: m.cur.slice(0, 7), previous_month: m.prev.slice(0, 7),
      totals: tot.map((t) => ({ month: t.month, revenue_usd: usd(t.revenue_cents), profit_usd: usd(t.net_cents), loads: t.loads, miles: t.miles })),
      best_trucks: trucks.slice(0, 3).map((t) => ({ truck: t.unit_no, profit_usd: usd(t.net_cents) })),
      worst_trucks: trucks.slice(-3).reverse().map((t) => ({ truck: t.unit_no, profit_usd: usd(t.net_cents) })),
      receivables: { open_usd: usd(ar.open_cents), overdue_usd: usd(ar.overdue_cents) },
      on_time_this_month: { percent: ot.pct, stops_measured: ot.n },
      findings: ins.map((i) => ({ finding: i.title, at_stake_usd: usd(i.amount_cents), estimate: i.is_estimate })),
    };
  });

  const job = await withUser(u.id, async (q) => (await q<{ id: number }>(
    "insert into ai_jobs (kind, priority, status, started_at) values ('chat', 0, 'running', now()) returning id"))[0].id).catch(() => null);
  try {
    const url = (process.env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/$/, "");
    const r = await fetch(`${url}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      model, stream: false, think: process.env.OLLAMA_THINK === "1", keep_alive: process.env.OLLAMA_KEEP_ALIVE ?? "24h",
      options: { temperature: 0, num_ctx: Number(process.env.OLLAMA_NUM_CTX ?? 16384), num_predict: 1500 },
      messages: [
        { role: "system", content: "You write short business summaries for the owner of a trucking company. Use ONLY the facts in the JSON you are given. " +
          "Never add numbers, causes or advice that are not in the facts. Write dollar amounts exactly as given (you may round to whole dollars, e.g. $12,641). " +
          "month_so_far is not finished — say so. Mark amounts with estimate=true as estimates. Plain English, at most 170 words, 3 short paragraphs: how the month is going vs last month; best and worst trucks; what needs attention." },
        { role: "user", content: JSON.stringify(facts) },
      ] }) }).catch(() => null);
    if (!r) throw new Error(`The local AI isn't running at ${url}.`);
    if (!r.ok) throw new Error(`Local AI error ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json() as { message: { content: string } };
    const summary = j.message.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    const check = verify(summary, [facts], new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date()));
    return NextResponse.json({ summary, verified: check.ok, unverified: check.unverified, model, facts });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  } finally {
    if (job) await withUser(u.id, (q) => q("update ai_jobs set status = 'done', finished_at = now() where id = $1", [job])).catch(() => {});
  }
}
