import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "People" };

export default async function People(props: PageProps<"/people">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    rows: await q<{ id: number; full_name: string; role: string; short_name: string; active: boolean; unit_no: string | null; truck_id: number | null; seat: string | null; pct: number | null;
      pay_cents: number | null; deductions_cents: number | null; owed_cents: number | null; balance_cents: number | null }>(
      `select p.id, p.full_name, p.role, e.short_name, p.active, t.unit_no, t.id truck_id, a.seat,
              app.pay_percent(p.id, $2, a.pay_tier_id) pct,
              ${has(u, "settlements.view") ? `pm.pay_cents, pm.deductions_cents,
              (select coalesce(sum(o.expected_recurring_cents + 0),0) from owner_recovery o where o.truck_id = t.id and o.month = $1 and p.role = 'owner') owed_cents,
              (select coalesce(sum(amount_cents),0) from person_ledger l where l.person_id = p.id) balance_cents` : "null pay_cents, null deductions_cents, null owed_cents, null balance_cents"}
         from people p join entities e on e.id = p.entity_id
         left join truck_assignments a on a.person_id = p.id and $2::date between a.start_date and coalesce(a.end_date, 'infinity')
         left join trucks t on t.id = a.truck_id
         ${has(u, "settlements.view") ? "left join person_month_cost pm on pm.person_id = p.id and pm.month = $1" : ""}
        where ${entityCond("p.entity_id", 3)} and (p.active or $4)
        order by p.active desc, p.full_name`,
      [f.month, f.monthEnd, f.entityId, sp.all === "1"],
    ),
  }), "drivers.view");
  const pay = has(d.u, "settlements.view");
  return (
    <>
      <PageHeader title={`People · ${monthLabel(f.month)}`} entities={d.entities}>
        {has(d.u, "drivers.create", "drivers.edit") && <Link className="btn primary" href="/admin/people/new">+ Add person</Link>}
      </PageHeader>
      <div className="panel">
        {d.rows.length === 0 ? <div className="empty"><b>No drivers or owners yet</b><Link href="/admin/people/new">Add a person</Link> with every name they appear under on load sheets.</div> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Role</th><th>Co.</th><th>Truck</th><th className="num">Tier</th>
                {pay && <><th className="num">Pay (settled)</th><th className="num">Deductions charged</th><th className="num">Owner costs owed</th><th className="num">Ledger balance</th></>}</tr></thead>
              <tbody>{d.rows.map((p) => (
                <tr key={p.id} style={p.active ? undefined : { opacity: 0.55 }}>
                  <td><Link href={href(`/people/${p.id}`, sp)}>{p.full_name}</Link></td>
                  <td className="muted">{p.role === "owner" ? "Owner-op" : "Driver"}</td><td className="muted">{p.short_name}</td>
                  <td>{p.unit_no ? <Link href={`/trucks/${p.truck_id}`}>{p.unit_no}</Link> : <span className="faint">—</span>} <span className="faint small">{p.seat}</span></td>
                  <td className="num">{p.pct != null ? `${p.pct}%` : "—"}</td>
                  {pay && <>
                    <td className="num">{p.pay_cents != null ? money(p.pay_cents) : "—"}</td>
                    <td className="num">{p.deductions_cents != null ? money(p.deductions_cents) : "—"}</td>
                    <td className="num">{p.role === "owner" ? money(p.owed_cents ?? 0) : ""}</td>
                    <td className={`num ${(p.balance_cents ?? 0) > 0 ? "neg" : ""}`}>{p.balance_cents ? money(p.balance_cents) : ""}</td>
                  </>}
                </tr>))}
              </tbody>
            </table>
          </div>
        )}
        <p className="small muted mt"><Link href={href("/people", sp, { all: sp.all === "1" ? null : "1" })}>{sp.all === "1" ? "Hide inactive" : "Show inactive"}</Link></p>
      </div>
    </>
  );
}
