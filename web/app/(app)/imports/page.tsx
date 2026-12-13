import Link from "next/link";
import { db, has } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { ImportForm } from "./ImportForm";
import { voidBatch } from "./actions";
import { ImportsTable, type ImportBatchRow } from "./ImportsTable";

export const metadata = { title: "Imports" };

export default async function Imports(props: PageProps<"/imports">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => ({
    u,
    accounts: await q<{ id: number; label: string }>("select id, institution || ' · ' || nickname || ' ····' || last4 label from bank_accounts where active order by 2"),
    entities: await q<{ id: number; short_name: string }>("select id, short_name from entities where active order by id"),
    batches: await q<Omit<ImportBatchRow, "imported_at" | "voided_at"> & { imported_at: Date; voided_at: Date | null }>(
      `select b.id, b.source, b.filename, b.row_count, b.inserted, b.duplicates, b.errors, b.imported_at, us.name who, b.voided_at, b.void_reason, b.period_start::text, b.period_end::text
         from import_batches b left join users us on us.id = b.imported_by order by b.imported_at desc limit 100`),
    queues: (await q<{ fuel: number; bank: number; loads: number }>(
      "select (select count(*) from q_unassigned_fuel)::int fuel, (select count(*) from q_uncategorized_bank)::int bank, (select count(*) from q_unmatched_loads)::int loads"))[0],
  }), "imports.view", "imports.create");

  const serialized: ImportBatchRow[] = d.batches.map((b) => ({
    ...b,
    imported_at: b.imported_at.toISOString(),
    voided_at: b.voided_at ? b.voided_at.toISOString() : null,
  }));

  return (
    <>
      <PageHeader title="Imports" showFilters={false} />
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.voided && <div className="success" style={{ marginBottom: 12 }}>Batch voided. Its rows no longer count; re-import the corrected file.</div>}
      <div className="grid g-wide">
        <div className="panel">
          <h2>Import a file</h2>
          <p className="muted small mt">Every file is hashed: the same file can&apos;t be imported twice. You&apos;ll see a preview before anything is saved. Raw files are kept in <span className="mono">data/</span>, never in git.</p>
          <ImportForm accounts={d.accounts} entities={d.entities} />
        </div>
        <div className="panel">
          <h2>Queues</h2>
          <p className="muted small mt">Anything that can&apos;t be matched lands here — never dropped.</p>
          <table className="mt"><tbody>
            <tr><td><Link href="/fuel">Unassigned fuel</Link></td><td className={`num ${d.queues.fuel ? "neg" : ""}`}>{d.queues.fuel}</td></tr>
            <tr><td><Link href="/expenses">Uncategorized bank rows</Link></td><td className={`num ${d.queues.bank ? "neg" : ""}`}>{d.queues.bank}</td></tr>
            <tr><td><Link href="/reports?r=unmatched">Loads with no truck or driver</Link></td><td className={`num ${d.queues.loads ? "neg" : ""}`}>{d.queues.loads}</td></tr>
          </tbody></table>
          <h2 className="mt">Weekly routine (~20 min)</h2>
          <ol className="muted small mt" style={{ paddingLeft: 18 }}>
            <li>Import TCS, Mudflap and bank statements.</li>
            <li>Clear the unassigned fuel queue.</li>
            <li>Run rules and review new alerts.</li>
            <li>Glance at the Overview.</li>
          </ol>
        </div>
      </div>
      <div className="panel mt">
        <div className="panel-head"><h2>History</h2></div>
        <ImportsTable batches={serialized} canManage={has(d.u, "imports.manage")} voidAction={voidBatch} />
      </div>
    </>
  );
}
