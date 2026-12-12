"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/auth";
import type { Q } from "@/lib/db";
import { STATUSES, type LoadStatus } from "@/lib/dispatch";
import { TZ } from "@/lib/format";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
const n = (v: FormDataEntryValue | null) => (s(v) === "" ? null : Number(s(v)));
function cents(v: FormDataEntryValue | null): number | null {
  const m = s(v).replace(/[$,\s]/g, "");
  if (!m) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(m)) throw new Error("Rate must be a dollar amount like 2450.00");
  const [w, f = ""] = m.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
}
/** datetime-local (company time zone) → SQL expression parameter */
const ts = (v: FormDataEntryValue | null) => (s(v) ? s(v) : null);

type Stop = { kind: string; facility: string; address: string; city: string; state: string; zip: string; appt_start: string | null; appt_end: string | null; notes: string };

function readStops(fd: FormData): Stop[] {
  const kinds = fd.getAll("stop_kind");
  const stops: Stop[] = kinds.map((k, i) => ({
    kind: s(k), facility: s(fd.getAll("stop_facility")[i]), address: s(fd.getAll("stop_address")[i]),
    city: s(fd.getAll("stop_city")[i]), state: s(fd.getAll("stop_state")[i]).toUpperCase().slice(0, 2), zip: s(fd.getAll("stop_zip")[i]),
    appt_start: ts(fd.getAll("stop_start")[i]), appt_end: ts(fd.getAll("stop_end")[i]), notes: s(fd.getAll("stop_notes")[i]),
  })).filter((x) => x.city || x.address || x.facility);
  if (!stops.some((x) => x.kind === "pickup") || !stops.some((x) => x.kind === "delivery")) {
    throw new Error("Add at least one pickup and one delivery stop.");
  }
  for (const x of stops) if (!x.city || !x.state) throw new Error("Every stop needs a city and state.");
  return stops;
}

async function saveStops(q: Q, loadId: number, stops: Stop[]) {
  // Update stops in place (by position) so arrival/departure times and GPS locations survive an edit;
  // a stop whose place changed loses its old coordinates and gets located again.
  for (const [i, x] of stops.entries()) {
    await q(
      `insert into load_stops (load_id, seq, kind, facility, address, city, state, zip, appt_start, appt_end, notes)
       values ($1,$2,$3,$4,$5,$6,$7,$8, ($9::timestamp at time zone $12), ($10::timestamp at time zone $12), $11)
       on conflict (load_id, seq) do update set
         kind = excluded.kind, facility = excluded.facility, address = excluded.address, city = excluded.city, state = excluded.state,
         zip = excluded.zip, appt_start = excluded.appt_start, appt_end = excluded.appt_end, notes = excluded.notes,
         lat = case when (load_stops.facility, load_stops.address, load_stops.city, load_stops.state) is distinct from
                         (excluded.facility, excluded.address, excluded.city, excluded.state) then null else load_stops.lat end,
         lon = case when (load_stops.facility, load_stops.address, load_stops.city, load_stops.state) is distinct from
                         (excluded.facility, excluded.address, excluded.city, excluded.state) then null else load_stops.lon end,
         facility_id = case when (load_stops.facility, load_stops.city, load_stops.state) is distinct from
                                 (excluded.facility, excluded.city, excluded.state) then null else load_stops.facility_id end,
         geocode = case when (load_stops.facility, load_stops.address, load_stops.city, load_stops.state) is distinct from
                             (excluded.facility, excluded.address, excluded.city, excluded.state) then null else load_stops.geocode end`,
      [loadId, i + 1, x.kind, x.facility || null, x.address || null, x.city, x.state, x.zip || null, x.appt_start, x.appt_end, x.notes || null, TZ],
    );
  }
  await q("delete from load_stops where load_id = $1 and seq > $2", [loadId, stops.length]);
  // pickup / delivery dates on the load follow the first pickup and last delivery appointments
  await q(
    `update loads l set
        pu_date = coalesce((select (appt_start at time zone $2)::date from load_stops where load_id = l.id and kind = 'pickup' order by seq limit 1), l.pu_date, current_date),
        del_date = (select (coalesce(appt_end, appt_start) at time zone $2)::date from load_stops where load_id = l.id and kind = 'delivery' order by seq desc limit 1),
        origin_city = (select city from load_stops where load_id = l.id order by seq limit 1),
        origin_state = (select state from load_stops where load_id = l.id order by seq limit 1),
        dest_city = (select city from load_stops where load_id = l.id order by seq desc limit 1),
        dest_state = (select state from load_stops where load_id = l.id order by seq desc limit 1)
      where l.id = $1`, [loadId, TZ]);
}

function back(path: string, msg: string, err = false): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);
}

export async function saveLoad(id: number | null, fd: FormData) {
  let loadId = id ?? 0;
  try {
    const stops = readStops(fd);
    const rate = cents(fd.get("rate"));
    const loadNumber = s(fd.get("load_number"));
    if (!loadNumber) throw new Error("Enter a load number (broker reference or your own).");
    const entity = n(fd.get("entity_id"));
    if (!entity) throw new Error("Choose which company (LLC) runs this load.");
    const truck = n(fd.get("truck_id")), person = n(fd.get("person_id"));
    loadId = await db(async (q) => {
      const vals = [loadNumber, n(fd.get("customer_id")), entity, truck, person, rate ?? 0, s(fd.get("equipment")) || null,
        n(fd.get("weight_lbs")), s(fd.get("commodity")) || null, s(fd.get("instructions")) || null,
        s(fd.get("reference_numbers")) || null, n(fd.get("loaded_miles"))];
      let lid = id;
      if (!lid) {
        const status: LoadStatus = truck || person ? "assigned" : "new";
        const [r] = await q<{ id: number }>(
          `insert into loads (source, trip_id, load_id, load_number, customer_id, entity_id, truck_id, person_id, revenue_cents, equipment,
                              weight_lbs, commodity, instructions, reference_numbers, loaded_miles, status, dispatch_status, rate_verified, dispatcher_id, pu_date)
           values ('dispatch', $1, '', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'completed', $13, true, app.uid(), current_date) returning id`,
          [...vals, status]);
        lid = r.id;
        await q("insert into load_events (load_id, kind, to_status, body) values ($1, 'status', $2, 'Load created')", [lid, status]);
      } else {
        await q(
          `update loads set trip_id = $1, load_number = $1, customer_id = $2, entity_id = $3, truck_id = $4, person_id = $5, revenue_cents = $6,
                  equipment = $7, weight_lbs = $8, commodity = $9, instructions = $10, reference_numbers = $11, loaded_miles = $12
            where id = $13 and batch_id is null`, [...vals, lid]);
        if ((truck || person)) await q("update loads set dispatch_status = 'assigned' where id = $1 and dispatch_status in ('new','available')", [lid]);
      }
      await saveStops(q, lid!, stops);
      // Approved from the AI inbox: link the rate con and close the inbox item
      const inboxId = n(fd.get("inbox_id")), docId = n(fd.get("document_id"));
      if (inboxId && !id) {
        if (docId) await q("update documents set load_id = $2, category = 'load', doc_type = 'rate_con' where id = $1", [docId, lid]);
        await q("update ai_inbox set status = 'approved', result_load_id = $2, reviewed_by = app.uid(), reviewed_at = now(), updated_at = now() where id = $1 and status = 'new'", [inboxId, lid]);
        await q("insert into load_events (load_id, kind, body, source) values ($1, 'note', 'Created from the AI inbox (rate confirmation read by AI, approved by a person)', 'email')", [lid]);
      }
      return lid!;
    }, "dispatch.create", "dispatch.edit");
  } catch (e) {
    const msg = (e as { code?: string; message?: string }).code === "23505" ? "That load number already exists." : (e as Error).message;
    const inboxId = n(fd.get("inbox_id"));
    back(id ? `/dispatch/loads/${id}?edit=1` : inboxId ? `/inbox/${inboxId}` : "/dispatch/loads/new", msg, true);
  }
  revalidatePath("/dispatch");
  redirect(`/dispatch/loads/${loadId}?saved=${encodeURIComponent(id ? "Load updated." : "Load created.")}`);
}

export async function setLoadStatus(id: number, fd: FormData) {
  const to = s(fd.get("status")) as LoadStatus;
  const note = s(fd.get("note"));
  if (!STATUSES.includes(to)) throw new Error("bad status");
  const paidCancel = fd.get("paid_cancel") === "on";
  try {
    await db(async (q) => {
      await q(
        `update loads set dispatch_status = $2, updated_note = nullif($3, ''),
                status = case when $2 = 'cancelled' then (case when $4 then 'canceled_paid' else 'canceled_unpaid' end)
                              when status like 'canceled%' then 'completed' else status end
          where id = $1`, [id, to, note, paidCancel]);
    }, "dispatch.edit");
  } catch (e) {
    back(`/dispatch/loads/${id}`, (e as Error).message, true);
  }
  revalidatePath("/dispatch");
  redirect(`/dispatch/loads/${id}`);
}

export async function stopTime(loadId: number, stopId: number, which: "arrived" | "departed") {
  await db(async (q) => {
    await q(`update load_stops set ${which === "arrived" ? "arrived_at" : "departed_at"} = now(), arrival_source = coalesce(arrival_source, 'dispatch')
              where id = $1 and load_id = $2`, [stopId, loadId]);
    const [st] = await q<{ kind: string; city: string; seq: number }>("select kind, city, seq from load_stops where id = $1", [stopId]);
    await q("insert into load_events (load_id, kind, body) values ($1, 'stop', $2)",
      [loadId, `${which === "arrived" ? "Arrived at" : "Left"} ${st.kind} #${st.seq} (${st.city})`]);
    // move the load along with the stop
    const next = which === "arrived" ? (st.kind === "pickup" ? "at_pickup" : st.kind === "delivery" ? "at_delivery" : null)
                                     : (st.kind === "pickup" ? "picked_up" : st.kind === "delivery" ? "delivered" : null);
    if (next) await q("update loads set dispatch_status = $2 where id = $1 and dispatch_status not in ('completed','cancelled')", [loadId, next]);
  }, "dispatch.edit");
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

export async function addLoadExpense(loadId: number, fd: FormData) {
  try {
    const amount = cents(fd.get("amount"));
    if (!amount) throw new Error("Enter the amount.");
    await db(async (q) => {
      await q(`insert into load_expenses (load_id, kind, amount_cents, paid_by, billable, reimburse, note) values ($1,$2,$3,$4,$5,$6,$7)`,
        [loadId, s(fd.get("kind")) || "other", amount, s(fd.get("paid_by")) === "driver" ? "driver" : "company",
         fd.get("billable") === "on", fd.get("reimburse") === "on", s(fd.get("note")) || null]);
      await q("insert into load_events (load_id, kind, body) values ($1, 'note', $2)", [loadId, `Expense added: ${s(fd.get("kind"))} $${(amount / 100).toFixed(2)}`]);
    }, "dispatch.edit", "finance.edit");
  } catch (e) {
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

/** Takes an expense off a load (it was entered by mistake). */
export async function dropLoadExpense(loadId: number, expenseId: number) {
  await db(async (q) => { await q("delete from load_expenses where id = $1 and load_id = $2", [expenseId, loadId]); }, "dispatch.edit", "finance.edit");
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

export async function addLoadNote(loadId: number, fd: FormData) {
  const body = s(fd.get("body"));
  if (body) await db(async (q) => { await q("insert into load_events (load_id, kind, body) values ($1, 'note', $2)", [loadId, body]); }, "dispatch.view");
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

/** Assign a suggested truck (and its driver) to a load. */
export async function assignTruck(loadId: number, truckId: number, personId: number | null) {
  try {
    await db(async (q) => {
      await q(`update loads set truck_id = $2, person_id = $3, updated_note = 'Assigned from suggestions',
                      dispatch_status = case when dispatch_status in ('new','available') then 'assigned' else dispatch_status end
                where id = $1 and batch_id is null`, [loadId, truckId, personId]);
    }, "dispatch.edit");
  } catch (e) {
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath("/dispatch");
  redirect(`/dispatch/loads/${loadId}?saved=${encodeURIComponent("Truck assigned.")}`);
}
