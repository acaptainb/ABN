import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, moneyExact, date, monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { BarList } from "@/components/charts";
import { categorize, rerunRules } from "./actions";

export const metadata = { title: "Expenses" };

type Tx = { id: number; posted_date: string; description: string; payee: string | null; amount_cents: number; account_name: string;
  category: string | null; unit_no: string | null; short_name: string | null; is_personal: boolean; categorized_by: string | null };

export default async function Expenses(props: PageProps<"/expenses">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const cat = typeof sp.cat === "string" ? sp.cat : "";
  const search = typeof sp.q === "string" ? sp.q : "";
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    queue: await q<Tx>(
      `select t.id, t.posted_date, t.description, t.payee, t.amount_cents, t.account_name, null category, null unit_no, null short_name, t.is_personal, null categorized_by
         from q_uncategorized_bank t where ${entityCond("t.entity_id", 1)} order by abs(t.amount_cents) desc limit 25`, [f.entityId]),
    queueCount: (await q<{ n: number }>(`select count(*)::int n from q_uncategorized_bank where ${entityCond("entity_id", 1)}`, [f.entityId]))[0].n,
    rows: await q<Tx>(
      `select t.id, t.posted_date, t.description, t.payee, t.amount_cents, a.nickname account_name, c.name category, tr.unit_no, e.short_name, t.is_personal, t.categorized_by
         from bank_tx t join bank_accounts a on a.id = t.account_id left join categories c on c.id = t.category_id
         left join trucks tr on tr.id = t.truck_id left join entities e on e.id = t.entity_id
        where t.posted_date between $1 and $2 and ${entityCond("t.entity_id", 3)}
          and ($4 = '' or c.name = $4) and ($5 = '' or t.description ilike '%' || $5 || '%' or t.payee ilike '%' || $5 || '%')
        order by t.posted_date desc, t.id desc limit 400`, [f.month, f.monthEnd, f.entityId, cat, search]),
    totals: await q<{ name: string; kind: string; total: number }>(
      `select coalesce(c.name, 'Uncategorized') name, coalesce(c.kind, 'cost') kind, sum(-t.amount_cents)::bigint total
         from bank_tx t left join categories c on c.id = t.category_id
        where t.posted_date between $1 and $2 and ${entityCond("t.entity_id", 3)} and t.amount_cents < 0
          and coalesce(c.kind, 'cost') in ('cost') and not t.is_personal
        group by 1, 2 order by 3 desc`, [f.month, f.monthEnd, f.entityId]),
    vendors: await q<{ who: string; total: number; n: number }>(
      `select coalesce(nullif(t.payee,''), regexp_replace(t.description, '\\s+\\d.*$', '')) who, sum(-t.amount_cents)::bigint total, count(*)::int n
         from bank_tx t left join categories c on c.id = t.category_id
        where t.posted_date between $1 and $2 and ${entityCond("t.entity_id", 3)} and t.amount_cents < 0 and coalesce(c.kind,'cost') = 'cost'
        group by 1 order by 2 desc limit 10`, [f.month, f.monthEnd, f.entityId]),
    personal: (await q<{ c: number }>(`select coalesce(sum(-amount_cents),0)::bigint c from bank_tx where is_personal and posted_date between $1 and $2 and ${entityCond("entity_id", 3)}`, [f.month, f.monthEnd, f.entityId]))[0].c,
    categories: await q<{ id: number; name: string }>("select id, name from categories where active order by kind, name"),
    trucks: await q<{ id: number; unit_no: string }>("select id, unit_no from trucks where active order by unit_no"),
  }), "finance.view");
  const back = href("/expenses", sp);
  const canCat = has(d.u, "finance.edit");
  return (
    <>
      <PageHeader title={`Expenses · ${monthLabel(f.month)}`} entities={d.entities} />
      {sp.ran && <div className="success" style={{ marginBottom: 12 }}>Rules categorized {String(sp.ran)} rows.</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}

      {d.queueCount > 0 && (
        <div className="panel" style={{ borderColor: "var(--loss)", marginBottom: 14 }}>
          <div className="panel-head">
            <h2>Uncategorized queue <span className="badge high">{d.queueCount}</span></h2>
            {canCat && <form action={rerunRules.bind(null, back)}><button className="small">Re-run rules</button></form>}
          </div>
          <p className="muted small" style={{ marginTop: -6 }}>Biggest first, all months. Tick “save as rule” so the same payee is categorized automatically next time.</p>
          <div className="stack" style={{ gap: 8 }}>
            {d.queue.map((t) => (
              <form key={t.id} action={categorize.bind(null, t.id, back)} className="row" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                  <div>{t.description}</div>
                  <div className="muted small">{date(t.posted_date)} · {t.account_name}</div>
                </div>
                <b className={`num ${t.amount_cents < 0 ? "neg" : "pos"}`} style={{ minWidth: 90 }}>{moneyExact(t.amount_cents)}</b>
                {canCat ? <>
                  <select name="category_id" required defaultValue=""><option value="" disabled>Category…</option>{d.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  <select name="truck_id" defaultValue=""><option value="">No truck / overhead</option>{d.trucks.map((x) => <option key={x.id} value={x.id}>{x.unit_no}</option>)}</select>
                  <label className="check small"><input type="checkbox" name="is_personal" /> personal</label>
                  <label className="check small"><input type="checkbox" name="save_rule" /> save as rule:</label>
                  <input name="rule_pattern" defaultValue={t.description.split(/\s{2,}|\d{3,}/)[0].trim().slice(0, 30)} style={{ width: 150 }} />
                  <button className="primary small">Save</button>
                </> : <span className="muted small">read-only</span>}
              </form>
            ))}
          </div>
        </div>
      )}

      <div className="grid g-wide">
        <div className="panel">
          <div className="panel-head">
            <h2>Transactions</h2>
            <form className="row">
              <input type="hidden" name="m" value={f.m} />{f.entityId && <input type="hidden" name="co" value={f.entityId} />}
              <input name="q" placeholder="Search description or payee" defaultValue={search} />
              <select name="cat" defaultValue={cat}><option value="">All categories</option>{d.categories.map((c) => <option key={c.id}>{c.name}</option>)}</select>
              <button className="small">Filter</button>
            </form>
          </div>
          {d.rows.length === 0 ? <div className="empty"><b>No bank or card transactions this month</b>Import statements on the <Link href="/imports">Imports</Link> page.</div> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Date</th><th>Description</th><th>Account</th><th>Category</th><th>Truck</th><th>Co.</th><th className="num">Amount</th></tr></thead>
              <tbody>{d.rows.map((t) => (
                <tr key={t.id}>
                  <td className="small">{date(t.posted_date)}</td>
                  <td>{t.description}{t.is_personal && <> <span className="badge warn">personal</span></>}</td>
                  <td className="muted small">{t.account_name}</td>
                  <td>{t.category ?? <span className="neg">uncategorized</span>} {t.categorized_by === "rule" && <span className="faint small">(rule)</span>}</td>
                  <td>{t.unit_no ?? <span className="faint">—</span>}</td><td className="muted">{t.short_name}</td>
                  <td className={`num ${t.amount_cents < 0 ? "" : "pos"}`}>{moneyExact(t.amount_cents)}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </div>
        <div className="stack">
          <div className="panel"><h2>By category</h2><div className="mt">
            {d.totals.length === 0 ? <p className="muted">Nothing yet.</p> : <BarList rows={d.totals.map((t) => ({ label: <Link href={href("/expenses", sp, { cat: t.name === "Uncategorized" ? null : t.name })}>{t.name}</Link>, value: Number(t.total), color: t.name === "Uncategorized" ? "var(--loss)" : undefined }))} />}
          </div>
          {d.personal > 0 && <p className="small muted mt">Personal spending on business accounts: <b className="neg">{money(d.personal)}</b> (labeled, not hidden).</p>}
          </div>
          <div className="panel"><h2>Top vendors</h2>
            {d.vendors.length === 0 ? <p className="muted">Nothing yet.</p> : <table className="mt"><tbody>{d.vendors.map((v) => <tr key={v.who}><td>{v.who}</td><td className="muted small">{v.n}×</td><td className="num">{money(Number(v.total))}</td></tr>)}</tbody></table>}
          </div>
        </div>
      </div>
    </>
  );
}
