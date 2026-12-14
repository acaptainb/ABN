import { db, requireUser } from "@/lib/auth";
import { date, dateTime, moneyExact, timeOnly } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import { STATUS_LABEL, type LoadStatus } from "@/lib/dispatch";
import { OutboxBanner, StopButtons, UploadPaper } from "./DriverTools";
import { TelegramPairCard, type TelegramLinkRow } from "@/components/TelegramPairCard";
import { AnnouncementList, myAnnouncements } from "@/components/Announcements";
import { DaysOff, type MyDaysOff } from "./DaysOff";
import { AccidentReport } from "./AccidentReport";
import { driverNote } from "./actions";

export const metadata = { title: "My work" };

type Load = { id: number; ref: string; dispatch_status: string; pu_date: string; unit_no: string | null; equipment: string | null; commodity: string | null;
  weight_lbs: number | null; instructions: string | null; reference_numbers: string | null; origin_city: string | null; origin_state: string | null;
  dest_city: string | null; dest_state: string | null; loaded_miles: number | null };
type Stop = { id: number; load_id: number; seq: number; kind: string; facility: string | null; address: string | null; city: string; state: string; zip: string | null;
  appt_start: Date | null; appt_end: Date | null; arrived_at: Date | null; departed_at: Date | null; notes: string | null; result: string | null; late_min: number | null };

const ACTIVE = ["assigned", "dispatched", "in_transit", "at_pickup", "picked_up", "at_delivery"];
const mapUrl = (s: Stop) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([s.facility, s.address, s.city, s.state, s.zip].filter(Boolean).join(", "))}`;

// Driver portal — phone first. Everything here is limited to this driver by the database.
export default async function Portal() {
  const u = await requireUser("portal.view");
  if (!u.personId) {
    return (
      <>
        <PageHeader title={`Hi, ${u.name.split(" ")[0]}`} showFilters={false} />
        <div className="panel empty"><b>Your login isn&apos;t linked to a driver record yet</b>Ask the office to link your account in Admin → Users.</div>
      </>
    );
  }
  const d = await db(async (q) => {
    const loads = await q<Load>(
      `select l.id, coalesce(l.load_number, l.trip_id) ref, l.dispatch_status, l.pu_date, t.unit_no, l.equipment, l.commodity, l.weight_lbs::float8 weight_lbs, l.instructions,
              l.reference_numbers, l.origin_city, l.origin_state, l.dest_city, l.dest_state, l.loaded_miles::float8 loaded_miles
         from loads l left join trucks t on t.id = l.truck_id
        where l.dispatch_status = any($1) order by case when l.dispatch_status = 'assigned' then 1 else 0 end, l.pu_date, l.id limit 10`, [ACTIVE]);
    const ids = loads.map((l) => l.id);
    return {
      loads,
      daysOff: await q<MyDaysOff>("select id, app.day_range(from_on, to_on) days, status, answer from driver_time_off where person_id = app.person_id() and to_on >= (now() at time zone app.org_tz())::date and status <> 'cancelled' order by from_on limit 10"),
      today: (await q<{ d: string }>("select (now() at time zone app.org_tz())::date::text d"))[0].d,
      announcements: (await myAnnouncements(q)).filter((a) => (a.needs_confirm && !a.confirmed_at) || a.sent_at.getTime() > Date.now() - 14 * 86_400_000).slice(0, 5),
      stops: ids.length ? await q<Stop>("select id, load_id, seq, kind, facility, address, city, state, zip, appt_start, appt_end, arrived_at, departed_at, notes, result, late_min from load_stops where load_id = any($1) order by load_id, seq", [ids]) : [],
      docs: ids.length ? await q<{ id: number; load_id: number; doc_type: string; created_at: Date }>("select id, load_id, doc_type, created_at from documents where load_id = any($1) order by created_at desc", [ids]) : [],
      events: ids.length ? await q<{ load_id: number; ts: Date; body: string | null; to_status: string | null; source: string }>(
        "select load_id, ts, body, to_status, source from load_events where load_id = $1 order by ts desc limit 8", [ids[0]]) : [],
      recent: await q<{ id: number; ref: string; pu_date: string; dest_city: string | null; dest_state: string | null; dispatch_status: string; pod: boolean }>(
        `select l.id, coalesce(l.load_number, l.trip_id) ref, l.pu_date, l.dest_city, l.dest_state, l.dispatch_status,
                exists (select 1 from documents dc where dc.load_id = l.id and dc.doc_type in ('pod','bol')) pod
           from loads l where l.dispatch_status in ('delivered','completed') and l.pu_date > current_date - 45 order by l.pu_date desc limit 15`),
      settlements: await q<{ id: number; period_start: string; period_end: string; net_cents: number; status: string; paid_at: Date | null }>(
        "select id, period_start, period_end, net_cents, status, paid_at from settlements order by period_end desc limit 12"),
      ledger: await q<{ ts: Date; type: string; amount_cents: number; note: string | null }>("select ts, type, amount_cents, note from person_ledger order by ts desc limit 10"),
      balance: (await q<{ b: number }>("select coalesce(sum(amount_cents), 0)::bigint b from person_ledger"))[0].b,
      office: (await q<{ phone: string | null }>("select e.phone from people p join entities e on e.id = p.entity_id where p.id = app.person_id()"))[0]?.phone ?? null,
      telegramLinks: await q<{ id: number; username: string | null; first_name: string | null; language: string; linked_at: Date; last_seen_at: Date | null }>(
        "select id, username, first_name, language, linked_at, last_seen_at from telegram_links where active and (person_id = app.person_id() or user_id = app.uid()) order by linked_at desc",
      ),
    };
  }, "portal.view");
  const tgLinks: TelegramLinkRow[] = d.telegramLinks.map((l) => ({
    ...l,
    linked_at: l.linked_at.toISOString(),
    last_seen_at: l.last_seen_at ? l.last_seen_at.toISOString() : null,
  }));
  const current = d.loads.find((l) => l.dispatch_status !== "assigned") ?? d.loads[0] ?? null;
  const upcoming = d.loads.filter((l) => l !== current);
  const stopsOf = (id: number) => d.stops.filter((s) => s.load_id === id);
  const nextStop = current ? stopsOf(current.id).find((s) => !s.departed_at) : undefined;
  const missingPod = d.recent.filter((r) => !r.pod);

  return (
    <div className="portal">
      <LiveRefresh topics={["loads", "documents"]} wait={1500} />
      <PageHeader title={`Hi, ${u.name.split(" ")[0]}`} showFilters={false} />
      <OutboxBanner />

      {d.announcements.length > 0 && (
        <div className="panel"><h2>From the office</h2><div className="mt"><AnnouncementList items={d.announcements} /></div></div>
      )}

      {missingPod.length > 0 && (
        <div className="notice" style={{ marginBottom: 12 }}>Please send the signed BOL/POD for: {missingPod.map((r) => r.ref).join(", ")}</div>
      )}

      {!current ? (
        <div className="panel empty"><b>No loads right now</b>New loads from dispatch show up here (and you get a notification).</div>
      ) : (
        <div className="panel">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>Load {current.ref}</h2>
            <span className="badge info">{STATUS_LABEL[current.dispatch_status as LoadStatus] ?? current.dispatch_status}</span>
          </div>
          <div className="small muted">
            {current.unit_no ? `Truck ${current.unit_no} · ` : ""}{[current.equipment, current.commodity, current.weight_lbs ? `${current.weight_lbs.toLocaleString()} lbs` : null, current.loaded_miles ? `${current.loaded_miles} mi` : null].filter(Boolean).join(" · ")}
          </div>
          {current.reference_numbers && <div className="small mt">Refs: <span className="mono">{current.reference_numbers}</span></div>}
          {current.instructions && <div className="notice small mt"><b>Instructions:</b> {current.instructions}</div>}

          <div className="stack mt" style={{ gap: 10 }}>
            {stopsOf(current.id).map((s) => (
              <div key={s.id} className={`portal-stop ${s === nextStop ? "next" : ""} ${s.departed_at ? "done" : ""}`}>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div>
                    <div className="small faint">{s.seq}. {s.kind === "pickup" ? "PICKUP" : s.kind === "delivery" ? "DELIVERY" : "STOP"}</div>
                    <b>{s.facility ?? `${s.city}, ${s.state}`}</b>
                    <div className="small">{[s.address, `${s.city}, ${s.state} ${s.zip ?? ""}`.trim()].filter(Boolean).join(" · ")}</div>
                    <div className="small muted">Appointment: {s.appt_start ? `${dateTime(s.appt_start)}${s.appt_end ? ` – ${timeOnly(s.appt_end)}` : ""} CT` : "—"}</div>
                    {s.notes && <div className="small muted">{s.notes}</div>}
                    {s.arrived_at && <div className="small">Arrived {dateTime(s.arrived_at)}{s.result === "late" ? ` · ${s.late_min} min late` : s.result ? " · on time" : ""}{s.departed_at ? ` · left ${timeOnly(s.departed_at)}` : ""}</div>}
                  </div>
                  <a className="btn small" href={mapUrl(s)} target="_blank" rel="noreferrer">Map</a>
                </div>
                {s === nextStop && <div className="mt"><StopButtons stopId={s.id} arrived={Boolean(s.arrived_at)} departed={Boolean(s.departed_at)} /></div>}
              </div>
            ))}
          </div>

          <h3 className="mt">Send paperwork</h3>
          <UploadPaper loadId={current.id} />
          {d.docs.filter((x) => x.load_id === current.id).length > 0 && (
            <div className="small muted mt">Sent: {d.docs.filter((x) => x.load_id === current.id).map((x) => <a key={x.id} href={`/api/documents/${x.id}`} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>{x.doc_type.toUpperCase()}</a>)}</div>
          )}

          <h3 className="mt">Message the office</h3>
          <form action={driverNote.bind(null, current.id)} className="row">
            <input name="body" placeholder="Running late, detention, problem…" aria-label="Message to the office" style={{ flex: 1 }} />
            <button>Send</button>
          </form>
          {d.events.length > 0 && (
            <ul className="small muted mt" style={{ paddingLeft: 16 }}>
              {d.events.map((e, i) => <li key={i}>{dateTime(e.ts)} · {e.body ?? (e.to_status ? `Status: ${STATUS_LABEL[e.to_status as LoadStatus] ?? e.to_status}` : "")}{e.source === "driver" ? " (you)" : ""}</li>)}
            </ul>
          )}
        </div>
      )}

      <AccidentReport officePhone={d.office} />

      {upcoming.length > 0 && (
        <div className="panel">
          <h2>Next loads</h2>
          {upcoming.map((l) => (
            <div key={l.id} className="small" style={{ padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
              <b>{l.ref}</b> · pickup {date(l.pu_date)} · {l.origin_city}, {l.origin_state} → {l.dest_city}, {l.dest_state}
            </div>
          ))}
        </div>
      )}

      <DaysOff items={d.daysOff} today={d.today} />

      <div className="panel">
        <h2>My pay</h2>
        {d.settlements.length === 0 ? <p className="small muted">Settlements appear here after the office approves them.</p> : (
          <table><tbody>{d.settlements.map((s) => (
            <tr key={s.id}><td className="small">{date(s.period_start)} – {date(s.period_end)}</td><td className="num"><b>{moneyExact(s.net_cents)}</b></td>
              <td className="small">{s.status === "paid" ? <span className="badge ok">paid</span> : <span className="badge">approved</span>}</td>
              <td><a className="small" href={`/statement/${s.id}`} target="_blank" rel="noreferrer">Statement</a></td></tr>))}</tbody></table>
        )}
        {(d.ledger.length > 0 || d.balance !== 0) && (
          <>
            <h3 className="mt">Advances and deposits</h3>
            <div className="small">Balance: <b>{moneyExact(d.balance)}</b></div>
            <table className="mt"><tbody>{d.ledger.map((x, i) => <tr key={i}><td className="small">{date(x.ts)}</td><td className="small">{x.type.replace(/_/g, " ")}{x.note ? ` · ${x.note}` : ""}</td><td className="num small">{moneyExact(x.amount_cents)}</td></tr>)}</tbody></table>
          </>
        )}
      </div>

      {d.recent.length > 0 && (
        <div className="panel">
          <h2>Recent loads</h2>
          {d.recent.map((r) => (
            <div key={r.id} className="small row" style={{ justifyContent: "space-between", padding: "5px 0", borderBottom: "1px solid var(--line)" }}>
              <span><b>{r.ref}</b> · {date(r.pu_date)} → {r.dest_city}, {r.dest_state}</span>
              {r.pod ? <span className="badge ok">POD sent</span> : <span className="badge warn">POD missing</span>}
            </div>
          ))}
        </div>
      )}

      <TelegramPairCard links={tgLinks} />
    </div>
  );
}
