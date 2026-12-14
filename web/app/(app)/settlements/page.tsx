import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { PageHeader } from "@/components/PageHeader";
import { newRun } from "./actions";
import { SettlementsTable, type SettlementRow } from "./SettlementsTable";

export const metadata = { title: "Settlements" };

export default async function Settlements(props: PageProps<"/settlements">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const status = typeof sp.status === "string" ? sp.status : "";
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    rows: await q<SettlementRow>(
      `select s.id, p.full_name, p.id person_id, t.unit_no, e.short_name, s.period_start::text, s.period_end::text, s.gross_cents, s.pay_cents, s.deductions_cents, s.net_cents, s.status,
              (select count(*)::int from settlement_lines l where l.settlement_id = s.id and l.confirm_state = 'pending') pending, s.review_notes is not null flags
         from settlements s join people p on p.id = s.person_id join trucks t on t.id = s.truck_id join entities e on e.id = s.entity_id
        where ${entityCond("s.entity_id", 1)} and ($2 = '' or s.status = $2)
        order by s.period_end desc, s.status = 'void', p.full_name limit 300`, [f.entityId, status]),
  }), "settlements.view");
  const today = new Date();
  const mon = new Date(today); mon.setDate(today.getDate() - ((today.getDay() + 6) % 7) - 7);
  const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
  const iso = (x: Date) => x.toISOString().slice(0, 10);

  return (
    <>
      <PageHeader title="Settlements" entities={d.entities} showMonth={false} />
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      <div className="grid g-wide">
        <div className="panel">
          <div className="panel-head">
            <h2>Pay statements</h2>
            <div className="seg">
              {["", "draft", "reviewed", "approved", "paid", "void"].map((s) => (
                <Link key={s} href={href("/settlements", sp, { status: s || null })} className={status === s ? "on" : ""}>{s || "all"}</Link>
              ))}
            </div>
          </div>
          <SettlementsTable rows={d.rows} />
        </div>
        {has(d.u, "settlements.create", "settlements.edit") && (
          <div className="panel">
            <h2>New run</h2>
            <p className="muted small mt">Builds a draft per person from loads, assignments, tiers, recurring costs and fuel. Nothing is final until reviewed and approved.</p>
            <form action={newRun} className="stack mt">
              <div className="field"><label>Company</label><select name="entity_id" required defaultValue={f.entityId ?? ""}><option value="" disabled>Choose…</option>{d.entities.map((e) => <option key={e.id} value={e.id}>{e.short_name}</option>)}</select></div>
              <div className="field"><label>Period start</label><input type="date" name="start" defaultValue={iso(mon)} required /></div>
              <div className="field"><label>Period end</label><input type="date" name="end" defaultValue={iso(sun)} required /></div>
              <button className="primary">Build drafts</button>
            </form>
            <p className="small faint mt">Before trusting it: run two full periods both ways and explain every difference.</p>
          </div>
        )}
      </div>
    </>
  );
}
