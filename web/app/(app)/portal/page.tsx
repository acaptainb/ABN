import { db, requireUser } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { LiveRefresh } from "@/components/Live";
import { myAnnouncements } from "@/components/Announcements";
import { type TelegramLinkRow } from "@/components/TelegramPairCard";
import { logout } from "@/app/(auth)/actions";
import { type MyDaysOff } from "./DaysOff";
import { PortalApp, type PortalData } from "./PortalApp";

export const metadata = { title: "ABN Driver" };

type LoadRow = {
  id: number;
  ref: string;
  dispatch_status: string;
  pu_date: string;
  unit_no: string | null;
  equipment: string | null;
  commodity: string | null;
  weight_lbs: number | null;
  trailer_no: string | null;
  seal_number: string | null;
  pieces: number | null;
  reefer_temp_f: number | null;
  lumper_cents: number | null;
  instructions: string | null;
  reference_numbers: string | null;
  origin_city: string | null;
  origin_state: string | null;
  dest_city: string | null;
  dest_state: string | null;
  loaded_miles: number | null;
};

type StopRow = {
  id: number;
  load_id: number;
  seq: number;
  kind: string;
  facility: string | null;
  address: string | null;
  city: string;
  state: string;
  zip: string | null;
  appt_start: Date | null;
  appt_end: Date | null;
  arrived_at: Date | null;
  departed_at: Date | null;
  dock_door: string | null;
  stop_stage: string | null;
  notes: string | null;
  result: string | null;
  late_min: number | null;
};

const ACTIVE = ["assigned", "dispatched", "in_transit", "at_pickup", "picked_up", "at_delivery"];

// Driver portal — phone-first PWA. Everything here is limited to this driver by the database.
export default async function Portal() {
  const u = await requireUser("portal.view");
  if (!u.personId) {
    return (
      <>
        <PageHeader title={`Hi, ${u.name.split(" ")[0]}`} showFilters={false} />
        <div className="panel empty">
          <b>Your login isn&apos;t linked to a driver record yet</b>
          Ask the office to link your account in Admin → Users.
        </div>
      </>
    );
  }
  const personId = u.personId;

  const d = await db(async (q) => {
    const loads = await q<LoadRow>(
      `select l.id, coalesce(l.load_number, l.trip_id) ref, l.dispatch_status, l.pu_date::text, t.unit_no, l.equipment, l.commodity, l.weight_lbs::float8 weight_lbs,
              tr.number trailer_no, l.seal_number, l.pieces, l.reefer_temp_f::float8 reefer_temp_f,
              (select sum(e.amount_cents)::bigint from load_expenses e where e.load_id = l.id and e.kind = 'lumper') lumper_cents,
              l.instructions, l.reference_numbers, l.origin_city, l.origin_state, l.dest_city, l.dest_state, l.loaded_miles::float8 loaded_miles
         from loads l
         left join trucks t on t.id = l.truck_id
         left join trailers tr on tr.id = l.trailer_id
        where l.dispatch_status = any($1) order by case when l.dispatch_status = 'assigned' then 1 else 0 end, l.pu_date, l.id limit 10`,
      [ACTIVE],
    );
    const ids = loads.map((l) => l.id);
    const [assignedTruck] = await q<{ id: number; unit_no: string; odometer: number | null; odometer_at: string | null }>(
      `select t.id, t.unit_no, t.odometer::float8 odometer, t.odometer_at::text odometer_at
         from truck_assignments a join trucks t on t.id = a.truck_id
        where a.person_id = app.person_id() and current_date between a.start_date and coalesce(a.end_date, 'infinity')
        order by a.start_date desc limit 1`,
    );
    const [driverRow] = await q<{ ready_for_load: boolean | null; hos_hours_left: number | null; preferred_next_area: string | null }>(
      "select ready_for_load, hos_hours_left::float8 hos_hours_left, preferred_next_area from people where id = app.person_id()",
    );
    const trailers = await q<{ number: string }>("select number from trailers where active order by number limit 50");
    const [gpsSeen] = await q<{ eld_ts: Date | null; phone_ts: Date | null }>(
      `select max(ts) filter (where source <> 'phone') eld_ts,
              max(ts) filter (where source = 'phone') phone_ts
         from gps_positions
        where truck_id in (select app.my_truck_ids())`,
    );
    return {
      loads,
      assignedTruckId: assignedTruck?.id ?? null,
      assignedTruckUnit: assignedTruck?.unit_no ?? loads[0]?.unit_no ?? null,
      assignedTruckOdometer: assignedTruck?.odometer ?? null,
      assignedTruckOdometerAt: assignedTruck?.odometer_at ?? null,
      lastEldGpsAt: gpsSeen?.eld_ts ? gpsSeen.eld_ts.toISOString() : null,
      lastPhoneGpsAt: gpsSeen?.phone_ts ? gpsSeen.phone_ts.toISOString() : null,
      trailerOptions: trailers.map((tr) => tr.number),
      readyForLoad: driverRow?.ready_for_load ?? null,
      hosHoursLeft: driverRow?.hos_hours_left ?? null,
      preferredNextArea: driverRow?.preferred_next_area ?? null,
      daysOff: await q<MyDaysOff>(
        "select id, app.day_range(from_on, to_on) days, status, answer from driver_time_off where person_id = app.person_id() and to_on >= (now() at time zone app.org_tz())::date and status <> 'cancelled' order by from_on limit 10",
      ),
      today: (await q<{ d: string }>("select (now() at time zone app.org_tz())::date::text d"))[0].d,
      announcements: (await myAnnouncements(q))
        .filter((a) => (a.needs_confirm && !a.confirmed_at) || a.sent_at.getTime() > Date.now() - 14 * 86_400_000)
        .slice(0, 5),
      stops: ids.length
        ? await q<StopRow>(
            "select id, load_id, seq, kind, facility, address, city, state, zip, appt_start, appt_end, arrived_at, departed_at, dock_door, stop_stage, notes, result, late_min from load_stops where load_id = any($1) order by load_id, seq",
            [ids],
          )
        : [],
      docs: ids.length
        ? await q<{ id: number; load_id: number; doc_type: string; created_at: Date }>(
            "select id, load_id, doc_type, created_at from documents where load_id = any($1) order by created_at desc",
            [ids],
          )
        : [],
      events: ids.length
        ? await q<{ load_id: number; ts: Date; body: string | null; to_status: string | null; source: string }>(
            "select load_id, ts, body, to_status, source from load_events where load_id = $1 order by ts desc limit 8",
            [ids[0]],
          )
        : [],
      recent: await q<{
        id: number;
        ref: string;
        pu_date: string;
        dest_city: string | null;
        dest_state: string | null;
        dispatch_status: string;
        pod: boolean;
      }>(
        `select l.id, coalesce(l.load_number, l.trip_id) ref, l.pu_date::text, l.dest_city, l.dest_state, l.dispatch_status,
                exists (select 1 from documents dc where dc.load_id = l.id and dc.doc_type in ('pod','bol')) pod
           from loads l where l.dispatch_status in ('delivered','completed') and l.pu_date > current_date - 45 order by l.pu_date desc limit 15`,
      ),
      settlements: await q<{
        id: number;
        period_start: string;
        period_end: string;
        net_cents: number;
        status: string;
        paid_at: Date | null;
      }>("select id, period_start::text, period_end::text, net_cents, status, paid_at from settlements order by period_end desc limit 12"),
      ledger: await q<{ ts: Date; type: string; amount_cents: number; note: string | null }>(
        "select ts, type, amount_cents, note from person_ledger order by ts desc limit 10",
      ),
      balance: (await q<{ b: number }>("select coalesce(sum(amount_cents), 0)::bigint b from person_ledger"))[0].b,
      office:
        (
          await q<{ phone: string | null }>(
            "select e.phone from people p join entities e on e.id = p.entity_id where p.id = app.person_id()",
          )
        )[0]?.phone ?? null,
      telegramLinks: await q<{
        id: number;
        username: string | null;
        first_name: string | null;
        language: string;
        linked_at: Date;
        last_seen_at: Date | null;
      }>(
        "select id, username, first_name, language, linked_at, last_seen_at from telegram_links where active and (person_id = app.person_id() or user_id = app.uid()) order by linked_at desc",
      ),
    };
  }, "portal.view");

  const tgLinks: TelegramLinkRow[] = d.telegramLinks.map((l) => ({
    ...l,
    linked_at: l.linked_at.toISOString(),
    last_seen_at: l.last_seen_at ? l.last_seen_at.toISOString() : null,
  }));

  const initialData: PortalData = {
    personId,
    firstName: u.name.split(" ")[0],
    today: d.today,
    officePhone: d.office,
    assignedTruckId: d.assignedTruckId,
    assignedTruckUnit: d.assignedTruckUnit,
    assignedTruckOdometer: d.assignedTruckOdometer,
    assignedTruckOdometerAt: d.assignedTruckOdometerAt,
    lastEldGpsAt: d.lastEldGpsAt,
    lastPhoneGpsAt: d.lastPhoneGpsAt,
    trailerOptions: d.trailerOptions,
    readyForLoad: d.readyForLoad,
    hosHoursLeft: d.hosHoursLeft,
    preferredNextArea: d.preferredNextArea,
    loads: d.loads,
    stops: d.stops.map((s) => ({
      ...s,
      appt_start: s.appt_start ? s.appt_start.toISOString() : null,
      appt_end: s.appt_end ? s.appt_end.toISOString() : null,
      arrived_at: s.arrived_at ? s.arrived_at.toISOString() : null,
      departed_at: s.departed_at ? s.departed_at.toISOString() : null,
    })),
    docs: d.docs.map((x) => ({ ...x, created_at: x.created_at.toISOString() })),
    events: d.events.map((e) => ({ ...e, ts: e.ts.toISOString() })),
    recent: d.recent,
    settlements: d.settlements.map((s) => ({
      ...s,
      paid_at: s.paid_at ? s.paid_at.toISOString() : null,
    })),
    ledger: d.ledger.map((x) => ({ ...x, ts: x.ts.toISOString() })),
    balance: Number(d.balance),
    daysOff: d.daysOff,
    announcements: d.announcements.map((a) => ({
      ...a,
      sent_at: a.sent_at.toISOString(),
      confirmed_at: a.confirmed_at ? a.confirmed_at.toISOString() : null,
    })),
    telegramLinks: tgLinks,
  };

  return (
    <>
      <LiveRefresh topics={["loads", "documents"]} wait={1500} />
      <PortalApp initialData={initialData} logoutAction={logout} />
    </>
  );
}
