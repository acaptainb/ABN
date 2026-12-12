import { db, has } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { ImportForm } from "./ImportForm";
import { voidBatch } from "./actions";

export const metadata = { title: "Imports" };

export default async function Imports(props: PageProps<"/imports">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => ({
    u,
    accounts: await q<{ id: number; label: string }>("select id, institution || ' · ' || nickname || ' ····' || last4 label from bank_accounts where active order by 2"),
    entities: await q<{ id: number; short_name: string }>("select id, short_name from entities where active order by id"),
    batches: await q<{ id: number; source: string; filename: string; row_count: number; inserted: number; duplicates: number; errors: number; imported_at: Date; who: string | null; voided_at: Date | null; void_reason: string | null; period_start: string | null; period_end: string | null }>(
      `select b.id, b.source, b.filename, b.row_count, b.inserted, b.duplicates, b.errors, b.imported_at, us.name who, b.voided_at, b.void_reason, b.period_start::text, b.period_end::text
         from import_batches b left join users us on us.id = b.imported_by order by b.imported_at desc limit 100`),
    queues: (await q<{ fuel: number; bank: number; loads: number }>(
      "select (select count(*) from q_unassigned_fuel)::int fuel, (select count(*) from q_uncategorized_bank)::int bank, (select count(*) from q_unmatched_loads)::int loads"))[0],
  }), "imports.view", "imports.create");
  return (
    <>
      <PageHeader title="Imports" showFilters={false} />
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.voided && <div className="success" style={{ marginBottom: 12 }}>Batch voided. Its rows no longer count; re-import the corrected file.</div>}
      <div className="grid g-wide">
        <div className="panel">
          <h2>Import a file</h2>
          <p className="muted small">Every file is hashed: the same file can&apos;t be imported twice. You&apos;ll see a preview before anything is saved. Raw files are kept in <span className="mono">data/</span>, never in git.</p>
          <ImportForm accounts={d.accounts} entities={d.entities} />
        </div>
        <div className="panel">
          <h2>Queues</h2>
          <p className="muted small">Anything that can&apos;t be matched lands here — never dropped.</p>
          <table className="mt"><tbody>
            <tr><td><a href="/fuel">Unassigned fuel</a></td><td className={`num ${d.queues.fuel ? "neg" : ""}`}>{d.queues.fuel}</td></tr>
            <tr><td><a href="/expenses">Uncategorized bank rows</a></td><td className={`num ${d.queues.bank ? "neg" : ""}`}>{d.queues.bank}</td></tr>
            <tr><td><a href="/reports?r=unmatched">Loads with no truck or driver</a></td><td className={`num ${d.queues.loads ? "neg" : ""}`}>{d.queues.loads}</td></tr>
          </tbody></table>
          <h2 className="mt">Weekly routine (~20 min)</h2>
          <ol className="muted small" style={{ paddingLeft: 18 }}>
            <li>Import TCS, Mudflap and Relay trips.</li><li>Clear the unassigned fuel queue.</li><li>Run rules and review new alerts.</li><li>Glance at the Overview.</li>
          </ol>
        </div>
      </div>
      <div className="panel mt">
        <h2>History</h2>
        {d.batches.length === 0 ? <div className="empty"><b>Nothing imported yet</b>Start with the Relay trips CSV and your fuel card exports.</div> : (
          <div className="table-wrap mt"><table>
            <thead><tr><th>When</th><th>Source</th><th>File</th><th>Period</th><th className="num">Rows</th><th className="num">Inserted</th><th className="num">Duplicates</th><th className="num">Errors</th><th>By</th><th /></tr></thead>
            <tbody>{d.batches.map((b) => (
              <tr key={b.id} style={b.voided_at ? { opacity: 0.5 } : undefined}>
                <td className="small">{dateTime(b.imported_at)}</td><td>{b.source}</td><td className="mono">{b.filename}</td>
                <td className="small muted">{b.period_start ?? ""}{b.period_end ? ` → ${b.period_end}` : ""}</td>
                <td className="num">{b.row_count}</td><td className="num pos">{b.inserted}</td><td className="num">{b.duplicates}</td>
                <td className={`num ${b.errors ? "neg" : ""}`}>{b.errors}</td><td className="muted small">{b.who}</td>
                <td>{b.voided_at ? <span className="badge" title={b.void_reason ?? ""}>voided</span> : has(d.u, "imports.manage") && (
                  <form action={voidBatch.bind(null, b.id)} className="row"><input name="reason" placeholder="reason" style={{ width: 110 }} /><button className="small danger">Void</button></form>
                )}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
