import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters } from "@/lib/filters";
import { date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { saveCompliance } from "./actions";

export const metadata = { title: "DOT files" };

type Row = { subject: "driver" | "truck"; subject_id: number; label: string; company: string | null; items: number; ok: number; missing: number; expired: number; due_soon: number; no_copy: number; next_date: string | null; gaps: string | null };
type Req = { subject: string; key: string; label: string; months: number | null; rule: string; active: boolean; own_months: number | null };

export default async function Compliance(props: PageProps<"/compliance">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const d = await db(async (q, u) => ({
    entities: await entitiesQ(q),
    canSet: has(u, "settings.edit", "settings.manage"),
    rows: await q<Row>(
      `select s.subject, s.subject_id, s.label, e.short_name company, s.items, s.ok, s.missing, s.expired, s.due_soon, s.no_copy, s.next_date::text,
              (select string_agg(x.requirement, ' · ' order by x.status, x.requirement) from dot_file x where x.subject = s.subject and x.subject_id = s.subject_id and x.status in ('missing','expired')) gaps
         from dot_file_summary s left join entities e on e.id = s.entity_id where ${entityCond("s.entity_id", 1)}
        order by s.expired desc, s.missing desc, s.label`, [f.entityId]),
    reqs: await q<Req>(
      `select r.subject, r.key, r.label, r.months, r.rule, coalesce(c.active, true) active, c.months own_months
         from app.dot_requirements() r left join compliance_settings c on c.key = r.key order by r.subject, r.label`),
  }), "drivers.view", "fleet.view");
  const tables = [["driver", "Drivers"], ["truck", "Trucks"]] as const;
  return (
    <>
      <PageHeader title="DOT files" entities={d.entities} showMonth={false} />
      <p className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
        The papers a DOT audit asks for first. A starting list, not legal advice: have your safety person confirm it.
      </p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>Checklist saved.</div>}
      <div className="stack">
        {tables.map(([subject, title]) => {
          const rows = d.rows.filter((r) => r.subject === subject), bad = rows.filter((r) => r.missing || r.expired).length;
          return (
            <div key={subject} className="panel">
              <div className="panel-head"><h2>{title}</h2><span className="muted small">{rows.length ? (bad ? `${bad} of ${rows.length} incomplete` : "all complete") : ""}</span></div>
              {rows.length === 0 ? <p className="muted">No active {title.toLowerCase()}.</p> : (
                <div className="table-wrap"><table>
                  <thead><tr><th>{subject === "driver" ? "Driver" : "Truck"}</th><th>Company</th><th className="num">In order</th><th>Expired</th><th>Missing</th><th>Also</th><th>Next date</th></tr></thead>
                  <tbody>{rows.map((r) => (
                    <tr key={r.subject_id}>
                      <td><Link href={`/${subject === "driver" ? "people" : "trucks"}/${r.subject_id}?tab=dot`}>{r.label}</Link>{r.gaps && r.missing + r.expired <= 3 && <div className="small faint">{r.gaps}</div>}</td>
                      <td className="muted">{r.company ?? "—"}</td>
                      <td className="num">{r.ok} of {r.items}</td>
                      <td>{r.expired ? <span className="badge high">{r.expired}</span> : <span className="faint">0</span>}</td>
                      <td>{r.missing ? <span className="badge high">{r.missing}</span> : <span className="faint">0</span>}</td>
                      <td className="small muted">{[r.due_soon && `${r.due_soon} due soon`, r.no_copy && `${r.no_copy} without a copy`].filter(Boolean).join(", ") || "—"}</td>
                      <td className="small">{date(r.next_date)}</td>
                    </tr>))}</tbody>
                </table></div>
              )}
            </div>
          );
        })}
        {d.canSet && (
          <details className="panel">
            <summary style={{ cursor: "pointer" }}><b>Change the checklist</b></summary>
            <form action={saveCompliance} className="mt">
              <div className="table-wrap"><table>
                <thead><tr><th>Ask for it</th><th>For</th><th>Paper</th><th>Good for (months)</th></tr></thead>
                <tbody>{d.reqs.map((r) => (
                  <tr key={r.key}>
                    <td><input type="checkbox" name={`on_${r.key}`} defaultChecked={r.active} aria-label={`Ask for: ${r.label}`} /></td>
                    <td className="muted">{r.subject}</td>
                    <td>{r.label}<div className="small faint">{r.rule}</div></td>
                    <td>{r.months == null ? <span className="faint small">until its own date</span> : <input type="number" min={1} max={60} name={`months_${r.key}`} defaultValue={r.own_months ?? r.months} aria-label={`Months: ${r.label}`} style={{ width: 80 }} />}</td>
                  </tr>))}</tbody>
              </table></div>
              <button className="primary mt">Save checklist</button>
            </form>
          </details>
        )}
      </div>
    </>
  );
}
