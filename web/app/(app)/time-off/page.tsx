import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { href, one, readFilters } from "@/lib/filters";
import { date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { KeepForm } from "@/components/KeepForm";
import { LiveRefresh } from "@/components/Live";
import { addTimeOff, answerTimeOff } from "./actions";

export const metadata = { title: "Driver calendar" };

const DAYS = 28;
type Driver = { id: number; full_name: string; unit_no: string | null; last_off: string | null };
type Load = { person_id: number; load_id: number; ref: string; a: number; b: number; place: string };
type Off = { id: number; person_id: number; full_name: string; days: string; a: number; b: number; from_on: string; kind: string; status: string; note: string | null; loads: string | null };
const KIND: Record<string, string> = { home: "Home time", vacation: "Vacation", sick: "Sick", other: "Other" };

export default async function TimeOff(props: PageProps<"/time-off">) {
  const sp = await props.searchParams, f = readFilters(sp), want = one(sp.from);
  const d = await db(async (q, u) => {
    const [{ today, start }] = await q<{ today: string; start: string }>(
      "select t::text today, coalesce($1::date, t)::text start from (select (now() at time zone app.org_tz())::date t) x", [want && /^\d{4}-\d{2}-\d{2}$/.test(want) && !Number.isNaN(Date.parse(want)) ? want : null]);
    return {
      today, start, edit: has(u, "dispatch.edit", "drivers.edit"), entities: await entitiesQ(q),
      drivers: await q<Driver>(
        `select p.id, p.full_name, t.unit_no, (select max(least(o.to_on, $1::date))::text from driver_time_off o where o.person_id = p.id and o.status = 'approved' and o.from_on < $1) last_off
           from people p left join lateral (select t.unit_no from truck_assignments a join trucks t on t.id = a.truck_id where a.person_id = p.id and $1::date between a.start_date and coalesce(a.end_date, 'infinity') order by a.start_date desc limit 1) t on true
          where p.active and p.status <> 'inactive' and ${entityCond("p.entity_id", 2)} order by p.full_name`, [today, f.entityId]),
      // a load belongs to its driver, or to whoever is on the truck that day (both, for a team)
      loads: await q<Load>(
        `select distinct coalesce(l.person_id, a.person_id) person_id, l.id load_id, coalesce(l.load_number, l.trip_id, '#' || l.id) ref, l.pu_date - $1::date a, greatest(coalesce(l.del_date, l.pu_date), l.pu_date) - $1::date b,
                concat_ws(' → ', l.origin_city, l.dest_city) place
           from loads l left join truck_assignments a on a.truck_id = l.truck_id and l.person_id is null and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity')
          where l.void_key = 0 and l.dispatch_status <> 'cancelled' and l.pu_date < $1::date + $2::int and l.pu_date > $1::date - 30 and coalesce(l.del_date, l.pu_date) >= $1::date and coalesce(l.person_id, a.person_id) is not null`, [start, DAYS]),
      off: await q<Off>(
        `select o.id, o.person_id, p.full_name, app.day_range(o.from_on, o.to_on) days, o.from_on - $1::date a, o.to_on - $1::date b, o.from_on::text, o.kind, o.status, o.note,
                (select string_agg(distinct coalesce(l.load_number, l.trip_id, '#' || l.id), ', ') from loads l
                  where l.void_key = 0 and l.dispatch_status not in ('cancelled','delivered','completed') and l.pu_date <= o.to_on and coalesce(l.del_date, l.pu_date) >= o.from_on
                    and (l.person_id = o.person_id or (l.person_id is null and exists (select 1 from truck_assignments a where a.truck_id = l.truck_id and a.person_id = o.person_id and l.pu_date between a.start_date and coalesce(a.end_date, 'infinity'))))) loads
           from driver_time_off o join people p on p.id = o.person_id
          where o.status in ('requested','approved') and (o.to_on >= $1::date or (o.status = 'requested' and o.to_on >= $2::date)) and ${entityCond("p.entity_id", 3)} order by o.from_on, p.full_name`, [start, today, f.entityId]),
    };
  }, "dispatch.view", "drivers.view");
  const at = (n: number) => { const x = new Date(d.start + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x; };
  const iso = (n: number) => at(n).toISOString().slice(0, 10);
  const days = Array.from({ length: DAYS }, (_, i) => ({ i, d: at(i), iso: iso(i) }));
  const asked = d.off.filter((o) => o.status === "requested"), planned = d.off.filter((o) => o.status === "approved");
  const group = <T extends { person_id: number }>(xs: T[]) => { const m = new Map<number, T[]>(); for (const x of xs) m.set(x.person_id, [...(m.get(x.person_id) ?? []), x]); return m; };
  const loadsOf = group(d.loads), offOf = group(d.off);
  const free = d.drivers.filter((p) => !(loadsOf.get(p.id) ?? []).some((l) => l.a <= 0 && l.b >= 0) && !(offOf.get(p.id) ?? []).some((o) => o.status === "approved" && o.a <= 0 && o.b >= 0)).length;
  return (
    <>
      <LiveRefresh topics={["loads"]} wait={2000} />
      <PageHeader title="Driver calendar" entities={d.entities} showMonth={false}>
        <Link className="btn" href={href("/time-off", sp, { from: iso(-14) })}>← 2 weeks</Link>
        <Link className="btn" href={href("/time-off", sp, { from: null })}>Today</Link>
        <Link className="btn" href={href("/time-off", sp, { from: iso(14) })}>2 weeks →</Link>
      </PageHeader>
      <div className="stack">
        {asked.length > 0 && (
          <div className="panel">
            <div className="panel-head"><h2>Waiting for your answer</h2><span className="badge med">{asked.length}</span></div>
            {asked.map((o) => (
              <div key={o.id} style={{ padding: "10px 0", borderTop: "1px solid var(--line)" }}>
                <b>{o.full_name}</b> · {o.days} <span className="faint small">{KIND[o.kind]}</span>{o.note && <div className="small muted">{o.note}</div>}
                {o.loads && <div className="small neg">Already planned on those days: {o.loads}</div>}
                {d.edit && (
                  <form className="row mt" action={answerTimeOff.bind(null, o.id, "approved")}>
                    <input name="answer" placeholder="Answer (optional)" aria-label={`Answer to ${o.full_name}`} maxLength={500} style={{ flex: 1, minWidth: 160 }} />
                    <button className="primary">Approve</button><button formAction={answerTimeOff.bind(null, o.id, "declined")}>Decline</button>
                  </form>)}
              </div>))}
          </div>
        )}

        <div className="panel">
          <div className="panel-head"><h2>{date(d.start)} – {date(iso(DAYS - 1))}</h2>
            <span className="small muted">{d.start === d.today && `${free} of ${d.drivers.length} without a load or day off today · `}<i className="cal-key load" /> on a load <i className="cal-key off" /> off <i className="cal-key asked" /> asked</span></div>
          {d.drivers.length === 0 ? <p className="muted">No active drivers.</p> : (
            <div className="table-wrap"><table className="cal">
              <thead><tr><th>Driver</th>{days.map((x) => <th key={x.i} className={`${[0, 6].includes(x.d.getUTCDay()) ? "we" : ""} ${x.iso === d.today ? "now" : ""}`}>{x.d.toLocaleDateString("en-US", { weekday: "narrow", timeZone: "UTC" })}<br />{x.d.getUTCDate()}</th>)}<th>Last day off</th></tr></thead>
              <tbody>{d.drivers.map((p) => (
                <tr key={p.id}><td><Link href={`/people/${p.id}`}>{p.full_name}</Link>{p.unit_no && <span className="faint small"> {p.unit_no}</span>}</td>
                  {days.map((x) => {
                    const o = offOf.get(p.id)?.find((y) => y.a <= x.i && y.b >= x.i), l = loadsOf.get(p.id)?.find((y) => y.a <= x.i && y.b >= x.i);
                    const label = [l && `Load ${l.ref}: ${l.place}`, o && `${KIND[o.kind]} ${o.days}${o.status === "requested" ? " (asked)" : ""}`].filter(Boolean).join(" · ");
                    const cls = o && l && o.status === "approved" ? "both" : l ? "load" : o ? (o.status === "approved" ? "off" : "asked") : "";
                    return <td key={x.i} className={`${[0, 6].includes(x.d.getUTCDay()) ? "we" : ""} ${x.iso === d.today ? "now" : ""}`}>{cls && (l ? <Link href={`/dispatch/loads/${l.load_id}`} className={`cal-cell ${cls}`} title={label} aria-label={label} prefetch={false} tabIndex={l.a === x.i || x.i === 0 ? 0 : -1} /> : <span className={`cal-cell ${cls}`} title={label} role="img" aria-label={label} />)}</td>;
                  })}
                  <td className="small muted" style={{ whiteSpace: "nowrap" }}>{p.last_off ? date(p.last_off) : "—"}</td></tr>))}</tbody>
            </table></div>
          )}
        </div>

        <div className="grid g2">
          {d.edit && (
            <div className="panel"><h2>Enter days off</h2>
              <KeepForm action={addTimeOff} submit="Save" className="form mt" clear>
                <div className="field"><label htmlFor="person_id">Driver</label><select id="person_id" name="person_id" required defaultValue=""><option value="">Choose</option>{d.drivers.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></div>
                <div className="field"><label htmlFor="kind">Reason</label><select id="kind" name="kind">{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                <div className="field"><label htmlFor="from_on">First day</label><input id="from_on" type="date" name="from_on" required /></div>
                <div className="field"><label htmlFor="to_on">Last day (empty = one day)</label><input id="to_on" type="date" name="to_on" /></div>
                <div className="field full"><label htmlFor="note">Note</label><input id="note" name="note" maxLength={500} /></div>
              </KeepForm></div>)}
          <div className="panel"><h2>Planned</h2>
            {planned.length === 0 ? <p className="muted">No days off planned.</p> : (
              <table className="mt"><tbody>{planned.map((o) => (
                <tr key={o.id}><td><b>{o.full_name}</b> · {o.days} <span className="faint small">{KIND[o.kind]}</span>{o.note && <div className="small muted">{o.note}</div>}{o.loads && <div className="small neg">Has a load then: {o.loads}</div>}</td>
                  <td className="num">{d.edit && <form action={answerTimeOff.bind(null, o.id, "cancelled")}><button className="small">Cancel</button></form>}</td></tr>))}</tbody></table>)}
          </div>
        </div>
      </div>
    </>
  );
}
