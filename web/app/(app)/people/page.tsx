import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { PeopleTable, type PersonRow } from "./PeopleTable";

export const metadata = { title: "People" };

export default async function People(props: PageProps<"/people">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    rows: await q<PersonRow>(
      `select p.id, p.full_name, p.role, e.short_name, p.active, t.unit_no, t.id truck_id, a.seat,
              app.pay_percent(p.id, $2, a.pay_tier_id)::float8 pct,
              ${has(u, "settlements.view") ? `pm.pay_cents, pm.deductions_cents,
              (select coalesce(sum(o.expected_recurring_cents + 0),0)::bigint from owner_recovery o where o.truck_id = t.id and o.month = $1 and p.role = 'owner') owed_cents,
              (select coalesce(sum(amount_cents),0)::bigint from person_ledger l where l.person_id = p.id) balance_cents` : "null pay_cents, null deductions_cents, null owed_cents, null balance_cents"}
         from people p join entities e on e.id = p.entity_id
         left join truck_assignments a on a.person_id = p.id and $2::date between a.start_date and coalesce(a.end_date, 'infinity')
         left join trucks t on t.id = a.truck_id
         ${has(u, "settlements.view") ? "left join person_month_cost pm on pm.person_id = p.id and pm.month = $1" : ""}
        where $1::date is not null and ${entityCond("p.entity_id", 3)} and (p.active or $4)
        order by p.active desc, p.full_name`,
      [f.month, f.monthEnd, f.entityId, sp.all === "1"],
    ),
  }), "drivers.view");
  const pay = has(d.u, "settlements.view");
  const keepQs = new URLSearchParams();
  if (typeof sp.co === "string" && sp.co) keepQs.set("co", sp.co);
  if (typeof sp.m === "string" && sp.m) keepQs.set("m", sp.m);
  const qs = keepQs.toString() ? `?${keepQs}` : "";

  return (
    <>
      <PageHeader title={`People · ${monthLabel(f.month)}`} entities={d.entities}>
        {has(d.u, "drivers.create", "drivers.edit") && <Link className="btn primary" href="/admin/people/new">+ Add person</Link>}
      </PageHeader>
      <div className="panel">
        <PeopleTable rows={d.rows} pay={pay} qs={qs} />
        <p className="small muted mt">
          <Link href={href("/people", sp, { all: sp.all === "1" ? null : "1" })}>{sp.all === "1" ? "Hide inactive" : "Show inactive"}</Link>
        </p>
      </div>
    </>
  );
}
