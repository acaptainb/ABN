import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { href, readFilters } from "@/lib/filters";
import { date, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { TODO_SQL, TodoList, type Todo } from "./lib";

export const metadata = { title: "Safety" };

type A = { id: number; day: string; city: string | null; state: string | null; unit_no: string | null; driver: string | null; description: string; injuries: number; fatalities: number; dot_recordable: boolean; preventable: string; claim_status: string; our_cost_cents: number };
type I = { id: number; inspected_on: string; state: string; report_number: string | null; level: number | null; unit_no: string | null; driver: string | null; violations: number; oos: number; certified_on: string | null; repairs: number };
type S = { subject: string; subject_id: number; label: string; accidents: number; recordable: number; preventable: number; inspections: number; clean: number; violations: number; out_of_service: number; last_on: string };

export default async function Safety(props: PageProps<"/safety">) {
  const sp = await props.searchParams;
  const f = readFilters(sp), tab = ["accidents", "inspections", "people"].includes(String(sp.tab)) ? String(sp.tab) : "overview";
  const d = await db(async (q, u) => ({
    entities: await entitiesQ(q),
    canEdit: has(u, "drivers.edit", "fleet.edit"), canReport: has(u, "drivers.edit", "fleet.edit", "dispatch.edit"), money: has(u, "finance.view"),
    todo: await q<Todo>(`${TODO_SQL} where ${entityCond("entity_id", 1)} order by due_at`, [f.entityId]),
    n: (await q<{ accidents: number; recordable: number; preventable: number; undecided: number; days: number | null; inspections: number; clean: number; vehicle_insp: number; vehicle_oos: number; driver_oos: number }>(
      `with a as (select * from accidents where void_reason is null and ${entityCond("entity_id", 1)}),
            i as (select i.*, count(v.id)::int n, coalesce(bool_or(v.out_of_service and v.area = 'vehicle'), false) v_oos, coalesce(bool_or(v.out_of_service and v.area = 'driver'), false) d_oos
                    from roadside_inspections i left join inspection_violations v on v.inspection_id = i.id and v.challenge <> 'removed'
                   where i.void_reason is null and ${entityCond("i.entity_id", 1)} and i.inspected_on > current_date - 365 group by i.id)
       select (select count(*)::int from a where occurred_at > now() - interval '365 days') accidents,
              (select count(*)::int from a where dot_recordable and occurred_at > now() - interval '365 days') recordable,
              (select count(*)::int from a where preventable = 'yes' and occurred_at > now() - interval '365 days') preventable,
              (select count(*)::int from a where preventable = 'undecided' and occurred_at > now() - interval '365 days') undecided,
              (select (now() at time zone app.org_tz())::date - max(occurred_at at time zone app.org_tz())::date from a where dot_recordable) days,
              (select count(*)::int from i) inspections, (select count(*)::int from i where n = 0) clean,
              (select count(*)::int from i where level is distinct from 3) vehicle_insp, (select count(*)::int from i where v_oos) vehicle_oos, (select count(*)::int from i where d_oos) driver_oos`, [f.entityId]))[0],
    accidents: tab === "accidents" ? await q<A>(
      `select a.id, (a.occurred_at at time zone app.org_tz())::date::text as day, a.city, a.state, t.unit_no, p.full_name driver, left(a.description, 120) description, a.injuries, a.fatalities, a.dot_recordable, a.preventable, a.claim_status, a.our_cost_cents
         from accidents a left join trucks t on t.id = a.truck_id left join people p on p.id = a.person_id
        where a.void_reason is null and ${entityCond("a.entity_id", 1)} order by a.occurred_at desc limit 300`, [f.entityId]) : [],
    inspections: tab === "inspections" ? await q<I>(
      `select i.id, i.inspected_on, i.state, i.report_number, i.level, t.unit_no, p.full_name driver, i.certified_on, v.n violations, v.oos, v.repairs
         from roadside_inspections i left join trucks t on t.id = i.truck_id left join people p on p.id = i.person_id
         cross join lateral (select count(*)::int n, count(*) filter (where out_of_service)::int oos, count(*) filter (where area <> 'driver')::int repairs from inspection_violations v where v.inspection_id = i.id) v
        where i.void_reason is null and ${entityCond("i.entity_id", 1)} order by i.inspected_on desc, i.id desc limit 300`, [f.entityId]) : [],
    subjects: tab === "people" ? await q<S>(
      `select subject, subject_id, label, accidents, recordable, preventable, inspections, clean, violations, out_of_service, last_on::text from safety_by_subject where ${entityCond("entity_id", 1)}
        order by subject, preventable desc, out_of_service desc, violations desc, label`, [f.entityId]) : [],
  }), "drivers.view", "fleet.view");
  const n = d.n, rate = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
  const tabs = [["overview", `To do (${d.todo.length})`], ["accidents", "Accidents"], ["inspections", "Roadside inspections"], ["people", "By driver and truck"]];
  return (
    <>
      <PageHeader title="Safety" entities={d.entities} showMonth={false}>
        {d.canReport && <Link className="btn" href="/safety/accidents/new">Record accident</Link>}
        {d.canEdit && <Link className="btn" href="/safety/inspections/new">Record inspection</Link>}
      </PageHeader>
      <nav className="tabs">{tabs.map(([k, l]) => <Link key={k} href={href("/safety", sp, { tab: k === "overview" ? null : k })} className={tab === k ? "on" : ""}>{l}</Link>)}</nav>

      {tab === "overview" && (
        <div className="stack">
          <div className="grid kpis">
            <div className="kpi"><div className="label">Last DOT-recordable accident</div><div className="value">{n.days == null ? "None" : n.days === 0 ? "Today" : `${n.days} day${n.days === 1 ? "" : "s"} ago`}</div><div className="sub">among the accidents entered here</div></div>
            <div className="kpi"><div className="label">Accidents, 12 months</div><div className="value">{n.accidents}</div><div className="sub">{n.recordable} DOT-recordable · {n.preventable} preventable{n.undecided ? ` · ${n.undecided} undecided` : ""}</div></div>
            <div className="kpi"><div className="label">Roadside inspections, 12 months</div><div className="value">{n.inspections}</div><div className="sub">{n.clean} without violations ({rate(n.clean, n.inspections)})</div></div>
            <div className="kpi"><div className="label">Put out of service</div><div className="value">{rate(n.vehicle_oos, n.vehicle_insp)}</div><div className="sub">trucks: {n.vehicle_oos} of {n.vehicle_insp} · drivers: {n.driver_oos} of {n.inspections} ({rate(n.driver_oos, n.inspections)})</div></div>
          </div>
          <div className="panel"><div className="panel-head"><h2>To do</h2><span className="muted small">A help for your safety person, not legal advice</span></div><TodoList items={d.todo} /></div>
          <div className="panel">
            <div className="panel-head"><h2>Accident register</h2></div>
            <p className="muted small">DOT-recordable accidents of the last 3 years: date, place, driver, injuries, deaths, hazardous material (49 CFR 390.15). An investigator may ask for this list.</p>
            <a className="btn mt" href={`/api/safety/register${f.entityId ? `?company=${f.entityId}` : ""}`}>Download register (CSV)</a>
          </div>
        </div>
      )}

      {tab === "accidents" && (
        <div className="panel table-wrap">{d.accidents.length === 0 ? <div className="empty"><b>No accidents entered</b>Small ones count too: a pattern shows before something serious happens.</div> : (
          <table><thead><tr><th>Date</th><th>What happened</th><th>Truck</th><th>Driver</th><th>Place</th><th>Preventable</th><th>Claim</th>{d.money && <th className="num">Paid by us</th>}</tr></thead>
            <tbody>{d.accidents.map((a) => (
              <tr key={a.id}>
                <td style={{ whiteSpace: "nowrap" }}><Link href={`/safety/accidents/${a.id}`}>{date(a.day)}</Link></td>
                <td>{a.description} {a.dot_recordable && <span className="badge high">DOT-recordable</span>}{a.injuries + a.fatalities > 0 && <div className="small neg">{[a.injuries && `${a.injuries} injured`, a.fatalities && `${a.fatalities} killed`].filter(Boolean).join(", ")}</div>}</td>
                <td>{a.unit_no ?? "—"}</td><td>{a.driver ?? "—"}</td><td className="small">{[a.city, a.state].filter(Boolean).join(", ") || "—"}</td>
                <td>{a.preventable === "undecided" ? <span className="badge med">not decided</span> : a.preventable}</td><td>{a.claim_status === "none" ? <span className="faint">—</span> : a.claim_status}</td>
                {d.money && <td className="num">{a.our_cost_cents ? moneyExact(a.our_cost_cents) : "—"}</td>}
              </tr>))}</tbody></table>)}
        </div>
      )}

      {tab === "inspections" && (
        <div className="panel table-wrap">{d.inspections.length === 0 ? <div className="empty"><b>No inspections entered</b>Enter the clean ones too: they show the good record.</div> : (
          <table><thead><tr><th>Date</th><th>State</th><th>Report</th><th>Truck</th><th>Driver</th><th className="num">Violations</th><th>Result</th></tr></thead>
            <tbody>{d.inspections.map((i) => (
              <tr key={i.id}>
                <td><Link href={`/safety/inspections/${i.id}`}>{date(i.inspected_on)}</Link></td><td>{i.state}</td><td className="mono small">{i.report_number ?? "—"}</td><td>{i.unit_no ?? "—"}</td><td>{i.driver ?? "—"}</td>
                <td className="num">{i.violations}</td>
                <td>{i.violations === 0 ? <span className="badge ok">no violations</span> : <>{i.oos > 0 && <span className="badge high">{i.oos} out of service</span>} {i.repairs > 0 && (i.certified_on ? <span className="badge ok">repaired</span> : <span className="badge med">repairs open</span>)}</>}</td>
              </tr>))}</tbody></table>)}
        </div>
      )}

      {tab === "people" && (
        <div className="stack">{([["driver", "Drivers", "people"], ["truck", "Trucks", "trucks"]] as const).map(([s, title, path]) => {
          const rows = d.subjects.filter((x) => x.subject === s);
          return (
            <div key={s} className="panel table-wrap"><div className="panel-head"><h2>{title}</h2><span className="muted small">last 24 months</span></div>
              {rows.length === 0 ? <p className="muted">Nothing recorded.</p> : (
                <table><thead><tr><th>{s === "driver" ? "Driver" : "Truck"}</th><th className="num">Accidents</th><th className="num">Preventable</th><th className="num">DOT-recordable</th><th className="num">Inspections</th><th className="num">Clean</th><th className="num">Violations</th><th className="num">Out of service</th><th>Last entry</th></tr></thead>
                  <tbody>{rows.map((r) => (
                    <tr key={r.subject_id}><td><Link href={`/${path}/${r.subject_id}`}>{r.label}</Link></td><td className="num">{r.accidents}</td><td className={`num ${r.preventable ? "neg" : ""}`}>{r.preventable}</td><td className="num">{r.recordable}</td>
                      <td className="num">{r.inspections}</td><td className="num">{r.clean}</td><td className="num">{r.violations}</td><td className={`num ${r.out_of_service ? "neg" : ""}`}>{r.out_of_service}</td><td className="small">{date(r.last_on)}</td></tr>))}</tbody></table>)}
            </div>);
        })}</div>
      )}
    </>
  );
}
