import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { DocsPanel } from "@/components/DocsPanel";
import { KeepForm } from "@/components/KeepForm";
import { addViolation, removeViolation, setChallenge } from "../../actions";
import { InspectionForm, options, TODO_SQL, TodoList, VoidForm, type Inspection, type Todo } from "../../lib";

export const metadata = { title: "Roadside inspection" };
const CHALLENGE: [string, string][] = [["none", "Not challenged"], ["requested", "Review requested (DataQs)"], ["removed", "Removed after review"], ["denied", "Review denied"]];

export default async function InspectionPage(props: PageProps<"/safety/inspections/[id]">) {
  const { id } = await props.params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const d = await db(async (q, u) => {
    const [i] = await q<Inspection>("select * from roadside_inspections where id = $1", [id]);
    if (!i) return null;
    return { i, o: await options(q, i.truck_id, i.person_id), edit: has(u, "drivers.edit", "fleet.edit") && !i.void_reason,
      today: (await q<{ t: string }>("select (now() at time zone app.org_tz())::date::text t"))[0].t,
      violations: await q<{ id: number; code: string | null; description: string; area: string; out_of_service: boolean; challenge: string }>("select id, code, description, area, out_of_service, challenge from inspection_violations where inspection_id = $1 order by out_of_service desc, id", [id]),
      todo: await q<Todo>(`${TODO_SQL} where inspection_id = $1`, [id]) };
  }, "drivers.view", "fleet.view");
  if (!d) notFound();
  const { i } = d;
  return (
    <>
      <PageHeader title={`Inspection · ${date(i.inspected_on)} · ${i.state}`} showFilters={false}><Link className="btn" href="/safety?tab=inspections">All inspections</Link></PageHeader>
      {i.void_reason && <div className="notice" style={{ marginBottom: 12 }}>Removed: {i.void_reason}</div>}
      <div className="grid g-wide">
        <div className="stack">
          <div className="panel">
            <div className="panel-head"><h2>Violations</h2><span className="muted small">{d.violations.length === 0 ? "a clean inspection so far" : `${d.violations.length} on the report`}</span></div>
            {d.violations.length > 0 && <div className="table-wrap"><table><tbody>{d.violations.map((v) => (
              <tr key={v.id} style={v.challenge === "removed" ? { opacity: 0.55 } : undefined}>
                <td className="mono small">{v.code ?? ""}</td><td>{v.description} <span className="faint small">{v.area}</span> {v.out_of_service && <span className="badge high">out of service</span>}</td>
                <td>{d.edit ? <form action={setChallenge.bind(null, v.id)} className="row" style={{ flexWrap: "nowrap" }}>
                  <select key={v.challenge} name="challenge" defaultValue={v.challenge} aria-label={`Review of ${v.description}`}>{CHALLENGE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><button className="small">Set</button></form>
                  : CHALLENGE.find(([k]) => k === v.challenge)?.[1]}</td>
                <td>{d.edit && <form action={removeViolation.bind(null, v.id)}><button className="small danger" aria-label={`Delete ${v.description}`}>✕</button></form>}</td>
              </tr>))}</tbody></table></div>}
            {d.edit && (
              <KeepForm action={addViolation.bind(null, i.id)} submit="Add violation" className="form mt" clear>
                <div className="field"><label htmlFor="code">Code</label><input id="code" name="code" placeholder="393.47(e)" /></div>
                <div className="field"><label htmlFor="area">About</label><select id="area" name="area"><option value="vehicle">Truck or trailer</option><option value="driver">Driver</option><option value="hazmat">Hazardous material</option></select></div>
                <div className="field full"><label htmlFor="vdescription">Violation</label><input id="vdescription" name="description" placeholder="As written on the report" required /></div>
                <label className="check full"><input type="checkbox" name="out_of_service" /> Put out of service: no driving until it is fixed</label>
              </KeepForm>
            )}
          </div>
          <div className="panel"><h2>Report</h2><div className="mt"><InspectionForm i={i} o={d.o} today={d.today} edit={d.edit} /></div></div>
        </div>
        <div className="stack">
          {!i.void_reason && <div className="panel"><h2>To do</h2><TodoList items={d.todo} links={false} />
            {d.todo.length > 0 && i.truck_id && <Link className="small" href={`/maintenance?truck=${i.truck_id}`}>Record the repair under Maintenance</Link>}</div>}
          <DocsPanel link={{ inspection_id: i.id }} category="company" docTypes={["roadside_report", "other"]} title="Report and repair papers" />
          {d.edit && <VoidForm kind="inspection" recordId={i.id} />}
        </div>
      </div>
    </>
  );
}
