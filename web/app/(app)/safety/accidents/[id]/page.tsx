import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { DocsPanel } from "@/components/DocsPanel";
import { AccidentForm, options, TODO_SQL, TodoList, VoidForm, type Accident, type Todo } from "../../lib";

export const metadata = { title: "Accident" };
const LOCAL = `'YYYY-MM-DD"T"HH24:MI'`;

export default async function AccidentPage(props: PageProps<"/safety/accidents/[id]">) {
  const { id } = await props.params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const d = await db(async (q, u) => {
    const [a] = await q<Accident>(
      `select a.*, to_char(a.occurred_at at time zone app.org_tz(), ${LOCAL}) occurred, to_char(a.alcohol_test_at at time zone app.org_tz(), ${LOCAL}) alcohol,
              to_char(a.drug_test_at at time zone app.org_tz(), ${LOCAL}) drug, (select coalesce(load_number, trip_id) from loads where id = a.load_id) load_ref from accidents a where a.id = $1`, [id]);
    if (!a) return null;
    return { a, o: await options(q, a.truck_id, a.person_id), edit: has(u, "drivers.edit", "fleet.edit") && !a.void_reason,
      now: (await q<{ t: string }>(`select to_char(now() at time zone app.org_tz(), ${LOCAL}) t`))[0].t,
      todo: await q<Todo>(`${TODO_SQL} where accident_id = $1 order by due_at`, [id]) };
  }, "drivers.view", "fleet.view");
  if (!d) notFound();
  const { a } = d;
  return (
    <>
      <PageHeader title={`Accident · ${date(a.occurred.slice(0, 10))}`} showFilters={false}><Link className="btn" href="/safety?tab=accidents">All accidents</Link></PageHeader>
      <div className="row" style={{ marginTop: -8, marginBottom: 12 }}>
        {a.void_reason && <span className="badge high">removed: {a.void_reason}</span>}
        <span className={`badge ${a.dot_recordable ? "high" : ""}`}>{a.dot_recordable ? "DOT-recordable" : "not DOT-recordable"}</span>
        {a.test_required && <span className="badge high">driver must be tested</span>}
        {a.source === "driver" && <span className="badge info">reported by the driver</span>}
        {a.load_id && <Link className="small" href={`/dispatch/loads/${a.load_id}`}>Load {a.load_ref ?? a.load_id}</Link>}
      </div>
      <div className="grid g-wide">
        <div className="panel"><AccidentForm a={a} o={d.o} now={d.now} edit={d.edit} /></div>
        <div className="stack">
          {!a.void_reason && <div className="panel"><h2>To do</h2><TodoList items={d.todo} links={false} /></div>}
          <DocsPanel link={{ accident_id: a.id }} category="company" docTypes={["accident_report", "accident_photo", "insurance", "other"]} title="Photos and papers" />
          {d.edit && <VoidForm kind="accident" recordId={a.id} />}
        </div>
      </div>
    </>
  );
}
