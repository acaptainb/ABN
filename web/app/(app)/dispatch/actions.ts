"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";
import type { Q } from "@/lib/db";
import { withUser } from "@/lib/db";
import { osrmUrl, parseOsrm, parseValhalla, valhallaRequest } from "@/lib/truck-route";
import { STATUSES, STATUS_LABEL, type LoadStatus } from "@/lib/dispatch";
import { TZ } from "@/lib/format";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
const n = (v: FormDataEntryValue | null) => (s(v) === "" ? null : Number(s(v)));
function cents(v: FormDataEntryValue | null): number | null {
  const m = s(v).replace(/[$,\s]/g, "");
  if (!m) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(m)) throw new Error("Amount must be a dollar amount like 2450.00");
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

/** Ask for a truck road, then a public driving road. Never store a straight line. */
async function cacheValhallaRoute(q: Q, loadId: number, userId: number) {
  const pts = await q<{ lat: number; lon: number }>(
    "select lat::float8 lat, lon::float8 lon from load_stops where load_id = $1 and lat is not null and lon is not null order by seq",
    [loadId],
  );
  if (pts.length < 2) return;
  const [row] = await q<{ route_polyline: string | null; weight_lbs: number | null }>(
    "select route_polyline, weight_lbs::float8 weight_lbs from loads where id = $1",
    [loadId],
  );
  const weight = row?.weight_lbs ?? null;
  const stops = pts;
  void withUser(userId, async (q2) => {
    const save = async (polyline: string, miles: number) => {
      await q2("update loads set route_polyline = $2, route_miles = $3 where id = $1", [loadId, polyline, miles]);
    };
    try {
      const endpoint = process.env.VALHALLA_URL || "http://127.0.0.1:8002/route";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(valhallaRequest(stops, weight)),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const parsed = parseValhalla(await res.json());
        if (parsed) {
          await save(parsed.polyline, parsed.miles);
          return;
        }
      }
    } catch {
      // local truck router is down; fall through to a public road route
    }
    try {
      const res = await fetch(osrmUrl(stops), { signal: AbortSignal.timeout(20000) });
      if (!res.ok) return;
      const parsed = parseOsrm(await res.json());
      if (!parsed) return;
      await save(parsed.polyline, parsed.miles);
    } catch {
      // no road yet; the map leaves the line off rather than drawing a straight guess
    }
  });
}

function back(path: string, msg: string, err = false): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);
}

export async function saveLoad(id: number | null, fd: FormData) {
  let loadId = id ?? 0;
  let warn: string | null = null;
  try {
    const stops = readStops(fd);
    const rate = cents(fd.get("rate"));
    const rateCon = cents(fd.get("rate_con"));
    const loadNumber = s(fd.get("load_number"));
    if (!loadNumber) throw new Error("Enter a load number (broker reference or your own).");
    const entity = n(fd.get("entity_id"));
    if (!entity) throw new Error("Choose which company (LLC) runs this load.");
    const truck = n(fd.get("truck_id")), trailer = n(fd.get("trailer_id")), person = n(fd.get("person_id"));
    const reeferTempRaw = n(fd.get("reefer_temp_f"));
    const reeferTemp = reeferTempRaw != null && Number.isFinite(reeferTempRaw) ? Math.round(reeferTempRaw) : null;
    const reeferModeRaw = s(fd.get("reefer_mode"));
    const reeferMode = reeferModeRaw === "continuous" || reeferModeRaw === "cycle" ? reeferModeRaw : null;
    const precool = fd.get("precool_required") === "on";
    const sealNumber = s(fd.get("seal_number")) || null;
    const shortPayReason = s(fd.get("short_pay_reason")) || null;
    const podHoldPay = fd.get("pod_hold_pay") === "on";
    const podVerified = fd.get("pod_verified") === "on";

    loadId = await db(async (q, u) => {
      const vals = [
        loadNumber, n(fd.get("customer_id")), entity, truck, person, rate ?? 0, s(fd.get("equipment")) || null,
        n(fd.get("weight_lbs")), s(fd.get("commodity")) || null, s(fd.get("instructions")) || null,
        s(fd.get("reference_numbers")) || null, n(fd.get("loaded_miles")),
        reeferTemp, reeferMode, precool, sealNumber, rateCon, shortPayReason, podHoldPay, podVerified, trailer,
      ];
      let lid = id;
      const overrideReason = s(fd.get("override_reason"));
      const puAppt = stops.find((x) => x.kind === "pickup")?.appt_start ?? null;
      const delStop = [...stops].reverse().find((x) => x.kind === "delivery");
      const delAppt = delStop?.appt_end ?? delStop?.appt_start ?? null;
      if (!lid) {
        const status: LoadStatus = truck || person ? "assigned" : "new";
        const needsOverrideFirst = Boolean(overrideReason && (truck || person));
        const [r] = await q<{ id: number }>(
          `insert into loads (source, trip_id, load_id, load_number, customer_id, entity_id, truck_id, person_id, revenue_cents, equipment,
                              weight_lbs, commodity, instructions, reference_numbers, loaded_miles,
                              reefer_temp_f, reefer_mode, precool_required, seal_number, rate_con_cents, short_pay_reason, pod_hold_pay, pod_verified,
                              trailer_id, status, dispatch_status, rate_verified, dispatcher_id, pu_date, del_date)
           values ('dispatch', $1, '', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, 'completed', $22, true, app.uid(),
                   coalesce(($23::timestamp at time zone $25)::date, current_date), ($24::timestamp at time zone $25)::date) returning id`,
          [
            ...vals.slice(0, 3),
            needsOverrideFirst ? null : truck,
            needsOverrideFirst ? null : person,
            ...vals.slice(5),
            needsOverrideFirst ? "new" : status,
            puAppt,
            delAppt,
            TZ,
          ],
        );
        lid = r.id;
        if (needsOverrideFirst) {
          await q("select app.allow_assignment($1, $2, $3, $4)", [lid, truck, person, overrideReason]);
          await q("update loads set truck_id = $2, person_id = $3, dispatch_status = $4 where id = $1", [lid, truck, person, status]);
        }
        await q("insert into load_events (load_id, kind, to_status, body) values ($1, 'status', $2, 'Load created')", [lid, status]);
      } else {
        if (overrideReason && (truck || person)) {
          await q("select app.allow_assignment($1, $2, $3, $4)", [lid, truck, person, overrideReason]);
        }
        await q(
          `update loads set trip_id = $1, load_number = $1, customer_id = $2, entity_id = $3, truck_id = $4, person_id = $5, revenue_cents = $6,
                  equipment = $7, weight_lbs = $8, commodity = $9, instructions = $10, reference_numbers = $11, loaded_miles = $12,
                  reefer_temp_f = $13, reefer_mode = $14, precool_required = $15, seal_number = $16, rate_con_cents = $17,
                  short_pay_reason = $18, pod_hold_pay = $19, pod_verified = $20, trailer_id = $21
            where id = $22 and batch_id is null`, [...vals, lid]);
        if ((truck || person)) await q("update loads set dispatch_status = 'assigned' where id = $1 and dispatch_status in ('new','available')", [lid]);
      }
      await saveStops(q, lid!, stops);
      await cacheValhallaRoute(q, lid!, u.id);

      const inboxId = n(fd.get("inbox_id")), docId = n(fd.get("document_id"));
      if (inboxId && !id) {
        if (docId) await q("update documents set load_id = $2, category = 'load', doc_type = 'rate_con' where id = $1", [docId, lid]);
        await q("update ai_inbox set status = 'approved', result_load_id = $2, reviewed_by = app.uid(), reviewed_at = now(), updated_at = now() where id = $1 and status = 'new'", [inboxId, lid]);
        await q("insert into load_events (load_id, kind, body, source) values ($1, 'note', 'Created from the AI inbox (rate confirmation read by AI, approved by a person)', 'email')", [lid]);
      }
      [{ warn }] = await q<{ warn: string | null }>("select app.broker_warn_for_load($1) warn", [lid]);
      return lid!;
    }, "dispatch.create", "dispatch.edit");
  } catch (e) {
    rethrowNext(e);
    const msg = (e as { code?: string; message?: string }).code === "23505" ? "That load number already exists." : (e as Error).message;
    const inboxId = n(fd.get("inbox_id"));
    back(id ? `/dispatch/loads/${id}?edit=1` : inboxId ? `/inbox/${inboxId}` : "/dispatch/loads/new", msg, true);
  }
  revalidatePath("/dispatch");
  redirect(`/dispatch/loads/${loadId}?saved=${encodeURIComponent(id ? "Load updated." : "Load created.")}${warn ? `&error=${encodeURIComponent(warn)}` : ""}`);
}

export async function setLoadStatus(id: number, fd: FormData) {
  const to = s(fd.get("status")) as LoadStatus;
  const note = s(fd.get("note"));
  if (!STATUSES.includes(to)) throw new Error("bad status");
  const paidCancel = fd.get("paid_cancel") === "on";
  const tonu = fd.get("tonu") === "on";
  const redirectTarget = s(fd.get("redirect_to")) === "/dispatch" ? "/dispatch" : `/dispatch/loads/${id}`;
  try {
    await db(async (q) => {
      await q(
        `update loads set dispatch_status = $2, updated_note = nullif($3, ''),
                status = case when $2 = 'cancelled' and $5 and not $4 then 'tonu'
                              when $2 = 'cancelled' then (case when $4 then 'canceled_paid' else 'canceled_unpaid' end)
                              when status like 'canceled%' or status = 'tonu' then 'completed' else status end
          where id = $1`, [id, to, note, paidCancel, tonu]);
    }, "dispatch.edit");
  } catch (e) {
    rethrowNext(e);
    back(redirectTarget, (e as Error).message, true);
  }
  revalidatePath("/dispatch");
  revalidatePath(`/dispatch/loads/${id}`);
  redirect(redirectTarget === "/dispatch" ? `/dispatch?saved=${encodeURIComponent(`Marked ${STATUS_LABEL[to].toLowerCase()}.`)}` : `/dispatch/loads/${id}`);
}

export async function togglePodFlags(loadId: number, fd: FormData) {
  const field = s(fd.get("field"));
  const nextVal = s(fd.get("value")) === "true";
  if (field !== "pod_verified" && field !== "pod_hold_pay") return;
  try {
    await db(async (q) => {
      await q(`update loads set ${field} = $2 where id = $1`, [loadId, nextVal]);
      await q("insert into load_events (load_id, kind, body) values ($1, 'note', $2)", [
        loadId,
        field === "pod_verified"
          ? nextVal
            ? "Signed POD marked verified"
            : "Signed POD verification cleared"
          : nextVal
            ? "Driver pay held pending POD verification"
            : "POD pay hold released",
      ]);
    }, "dispatch.edit", "finance.edit");
  } catch (e) {
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

export async function stopTime(loadId: number, stopId: number, which: "arrived" | "departed") {
  try {
    await db(async (q) => {
      const [st] = await q<{ kind: string; city: string; seq: number }>(
        `update load_stops set ${which === "arrived" ? "arrived_at" : "departed_at"} = now(), arrival_source = coalesce(arrival_source, 'dispatch')
          where id = $1 and load_id = $2 returning kind, city, seq`,
        [stopId, loadId],
      );
      if (!st) throw new Error("Stop not found.");
      await q("insert into load_events (load_id, kind, body) values ($1, 'stop', $2)",
        [loadId, `${which === "arrived" ? "Arrived at" : "Left"} ${st.kind} #${st.seq} (${st.city})`]);
      const next = which === "arrived" ? (st.kind === "pickup" ? "at_pickup" : st.kind === "delivery" ? "at_delivery" : null)
                                       : (st.kind === "pickup" ? "picked_up" : st.kind === "delivery" ? "delivered" : null);
      if (next) await q("update loads set dispatch_status = $2 where id = $1 and dispatch_status not in ('completed','cancelled')", [loadId, next]);
    }, "dispatch.edit");
  } catch (e) {
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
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
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

export async function dropLoadExpense(loadId: number, expenseId: number) {
  try {
    await db(async (q) => { await q("delete from load_expenses where id = $1 and load_id = $2", [expenseId, loadId]); }, "dispatch.edit", "finance.edit");
  } catch (e) {
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

export async function addLoadNote(loadId: number, fd: FormData) {
  const body = s(fd.get("body"));
  try {
    if (body) await db(async (q) => { await q("insert into load_events (load_id, kind, body) values ($1, 'note', $2)", [loadId, body]); }, "dispatch.view");
  } catch (e) {
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

export async function addCheckCall(loadId: number, fd: FormData) {
  const location = s(fd.get("location"));
  const tempRaw = s(fd.get("reefer_temp"));
  const eta = s(fd.get("eta"));
  const note = s(fd.get("note"));
  const parts = [
    location ? `Location: ${location}` : null,
    tempRaw ? `Reefer: ${tempRaw}°F` : null,
    eta ? `ETA: ${eta}` : null,
    note || null,
  ].filter(Boolean);
  if (!parts.length) back(`/dispatch/loads/${loadId}`, "Enter a location, temperature, ETA or note for the check call.", true);
  try {
    await db(async (q) => {
      await q("insert into load_events (load_id, kind, body) values ($1, 'check_call', $2)", [loadId, parts.join(" · ")]);
    }, "dispatch.edit", "dispatch.view");
  } catch (e) {
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch/loads/${loadId}`);
}

export async function assignTruck(loadId: number, truckId: number, personId: number | null) {
  try {
    await db(async (q) => {
      const [row] = await q<{ id: number }>(`update loads set truck_id = $2, person_id = $3, updated_note = 'Assigned from suggestions',
                      dispatch_status = case when dispatch_status in ('new','available') then 'assigned' else dispatch_status end
                where id = $1 and batch_id is null returning id`, [loadId, truckId, personId]);
      if (!row) throw new Error("Imported loads can't be reassigned here.");
    }, "dispatch.edit");
  } catch (e) {
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath("/dispatch");
  redirect(`/dispatch/loads/${loadId}?saved=${encodeURIComponent("Truck assigned.")}`);
}

export async function quickAssignTruck(fd: FormData) {
  const loadId = Number(fd.get("load_id"));
  const truckId = n(fd.get("truck_id"));
  const personId = n(fd.get("person_id"));
  if (!loadId) redirect("/dispatch");
  try {
    await db(async (q) => {
      const [row] = await q<{ id: number }>(
        `update loads
            set truck_id = $2,
                person_id = $3,
                trailer_id = coalesce(trailer_id, (select tr.id from trailers tr where tr.truck_id = $2 and tr.active order by tr.id limit 1)),
                updated_note = 'Quick-assigned from dispatch board',
                dispatch_status = case when $2::bigint is not null and dispatch_status in ('new','available') then 'assigned' else dispatch_status end
          where id = $1 and batch_id is null returning id`,
        [loadId, truckId, personId],
      );
      if (!row) throw new Error("Imported loads can't be reassigned from the board.");
    }, "dispatch.edit");
  } catch (e) {
    rethrowNext(e);
    redirect(`/dispatch?error=${encodeURIComponent((e as Error).message)}`);
  }
  revalidatePath("/dispatch");
  revalidatePath(`/dispatch/loads/${loadId}`);
  redirect(`/dispatch?saved=${encodeURIComponent(truckId ? "Truck assigned." : "Assignment cleared.")}`);
}

export async function dragAssignTruck(
  loadId: number,
  truckId: number,
): Promise<{ ok?: boolean; blocked?: boolean; error?: string }> {
  if (!Number.isInteger(loadId) || loadId <= 0 || !Number.isInteger(truckId) || truckId <= 0) {
    return { error: "Invalid load or truck." };
  }
  try {
    await db(async (q) => {
      const [load] = await q<{ batch_id: number | null; pu_date: string | null; del_date: string | null }>(
        "select batch_id, pu_date::text, del_date::text from loads where id = $1",
        [loadId],
      );
      if (!load) throw new Error("Load not found.");
      if (load.batch_id !== null) throw new Error("Imported loads cannot be reassigned from the board.");
      const [drv] = await q<{ person_id: number | null; trailer_id: number | null }>(
        `select
           (select a.person_id from truck_assignments a where a.truck_id = $1 and coalesce($2::date, current_date) between a.start_date and coalesce(a.end_date, 'infinity') order by a.seat limit 1) person_id,
           (select tr.id from trailers tr where tr.truck_id = $1 and tr.active order by tr.id limit 1) trailer_id`,
        [truckId, load.pu_date],
      );
      await q(
        `update loads
            set truck_id = $2,
                person_id = $3,
                trailer_id = coalesce(trailer_id, $4),
                updated_note = 'Drag-assigned on dispatch board',
                dispatch_status = case when dispatch_status in ('new','available') then 'assigned' else dispatch_status end
          where id = $1 and batch_id is null`,
        [loadId, truckId, drv?.person_id ?? null, drv?.trailer_id ?? null],
      );
    }, "dispatch.edit");
    revalidatePath("/dispatch");
    revalidatePath(`/dispatch/loads/${loadId}`);
    return { ok: true };
  } catch (e) {
    const msg = (e as Error).message.split("\n")[0];
    return { error: msg, blocked: /blocked|expired|assigned|leave/i.test(msg) };
  }
}

export async function createTrackingLink(loadId: number) {
  try {
    const token = await db(async (q) => {
      const [r] = await q<{ token: string }>("select app.create_tracking_link($1) token", [loadId]);
      return r.token;
    }, "dispatch.edit");
    revalidatePath(`/dispatch/loads/${loadId}`);
    return { token };
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0] };
  }
}

export async function revokeTrackingLink(loadId: number) {
  try {
    await db(async (q) => {
      await q("update load_tracking_links set revoked_at = now() where load_id = $1 and revoked_at is null", [loadId]);
    }, "dispatch.edit");
    revalidatePath(`/dispatch/loads/${loadId}`);
    return {};
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0] };
  }
}

export async function checkLoadRate(input: {
  rate_cents: number;
  miles: number | null;
  from_city: string;
  from_state: string;
  to_city: string;
  to_state: string;
  equipment?: string | null;
}): Promise<{
  miles: number;
  miles_from: string;
  rate_per_mile_cents: number;
  floor_per_mile_cents: number;
  short_cents: number;
  covers_costs: boolean;
  lane_floor: {
    lane: string;
    required_cents: number;
    short_cents: number;
    passes: boolean;
    min_rate_per_mile_cents: number | null;
    min_flat_cents: number | null;
  } | null;
} | null> {
  if (!input.rate_cents || input.rate_cents <= 0) return null;
  try {
    return await db(async (q) => {
      const rateCents = Math.round(input.rate_cents);
      const milesIn = input.miles && input.miles > 0 ? input.miles : null;
      const fromState = input.from_state.trim().toUpperCase() || null;
      const toState = input.to_state.trim().toUpperCase() || null;
      const [r] = await q<{
        miles: number;
        miles_from: string;
        rate_per_mile_cents: number;
        floor_per_mile_cents: number;
        short_cents: number;
        covers_costs: boolean;
      }>(
        `select miles::float8, miles_from, rate_per_mile_cents::float8, floor_per_mile_cents::float8,
                short_cents, covers_costs
           from app.rate_check($1, $2, $3, $4, $5, $6)`,
        [
          rateCents,
          milesIn,
          input.from_city.trim() || null,
          fromState,
          input.to_city.trim() || null,
          toState,
        ],
      );
      const effMiles = r?.miles ?? milesIn;
      const [lf] = fromState && toState
        ? await q<{
            origin_state: string;
            dest_state: string;
            min_rate_per_mile_cents: number | null;
            min_flat_cents: number | null;
            required_cents: number;
            short_cents: number;
            passes: boolean;
          }>(
            `select origin_state, dest_state, min_rate_per_mile_cents, min_flat_cents, required_cents, short_cents, passes
               from app.lane_floor_check($1, $2, $3, $4, $5)`,
            [fromState, toState, effMiles, rateCents, input.equipment?.trim() || null],
          )
        : [];
      const laneFloor = lf
        ? {
            lane: `${lf.origin_state}→${lf.dest_state}`,
            required_cents: lf.required_cents,
            short_cents: lf.short_cents,
            passes: lf.passes,
            min_rate_per_mile_cents: lf.min_rate_per_mile_cents,
            min_flat_cents: lf.min_flat_cents,
          }
        : null;
      if (!r && !laneFloor) return null;
      if (!r) {
        return {
          miles: effMiles ?? 0,
          miles_from: milesIn ? "given" : "lane",
          rate_per_mile_cents: effMiles && effMiles > 0 ? Math.round((rateCents / effMiles) * 10) / 10 : 0,
          floor_per_mile_cents: 0,
          short_cents: 0,
          covers_costs: true,
          lane_floor: laneFloor,
        };
      }
      return { ...r, lane_floor: laneFloor };
    }, "dispatch.view", "finance.view");
  } catch {
    return null;
  }
}

export async function checkAssignmentAction(input: {
  truckId: number | null;
  personId: number | null;
  pickupDate: string | null;
  deliveryDate: string | null;
  loadId: number | null;
}): Promise<{ blockers: string[]; warnings: string[] } | null> {
  if (!input.truckId && !input.personId) return null;
  try {
    return await db(async (q) => {
      const [r] = await q<{ res: { blockers: string[]; warnings: string[] } }>(
        "select app.assignment_check($1::bigint, $2::bigint, $3::date, $4::date, $5::bigint) as res",
        [input.truckId, input.personId, input.pickupDate || null, input.deliveryDate || null, input.loadId],
      );
      return r?.res ?? null;
    }, "dispatch.view");
  } catch {
    return null;
  }
}

export async function allowAndAssignLoad(fd: FormData) {
  const loadId = Number(fd.get("load_id") ?? 0);
  const truckRaw = String(fd.get("truck_id") ?? "").trim();
  const personRaw = String(fd.get("person_id") ?? "").trim();
  const truckId = truckRaw ? Number(truckRaw) : null;
  const personId = personRaw ? Number(personRaw) : null;
  const reason = String(fd.get("reason") ?? fd.get("override_reason") ?? "").trim();
  const rawReturn = String(fd.get("redirect_to") ?? "").trim();
  const returnTo = rawReturn.startsWith("/") && !rawReturn.startsWith("//") ? rawReturn : `/dispatch/loads/${loadId}`;
  try {
    if (!Number.isInteger(loadId) || loadId <= 0) throw new Error("Invalid load.");
    await db(async (q) => {
      await q("select app.allow_assignment($1::bigint, $2::bigint, $3::bigint, $4::text)", [
        loadId,
        truckId,
        personId,
        reason,
      ]);
      const [row] = await q<{ id: number }>(
        `update loads
            set truck_id = $2,
                person_id = $3,
                dispatch_status = case when ($2::bigint is not null or $3::bigint is not null) and dispatch_status in ('new','available') then 'assigned' else dispatch_status end
          where id = $1 and batch_id is null returning id`,
        [loadId, truckId, personId],
      );
      if (!row) throw new Error("Imported loads can't be reassigned here.");
    }, "dispatch.edit");
  } catch (e) {
    rethrowNext(e);
    back(returnTo, (e as Error).message.split("\n")[0], true);
  }
  revalidatePath("/dispatch");
  revalidatePath(`/dispatch/loads/${loadId}`);
  back(returnTo, "Assignment allowed with logged owner override.");
}

export async function queuePodChaser(loadId: number) {
  let sentTo = "";
  try {
    await db(async (q) => {
      const [row] = await q<{
        load_ref: string;
        driver_name: string | null;
        driver_email: string | null;
        origin_city: string | null;
        origin_state: string | null;
        dest_city: string | null;
        dest_state: string | null;
        unit_no: string | null;
      }>(
        `select coalesce(l.load_number, l.trip_id, '#' || l.id) load_ref, p.full_name driver_name, p.email driver_email,
                l.origin_city, l.origin_state, l.dest_city, l.dest_state, t.unit_no
           from loads l
           left join people p on p.id = l.person_id
           left join trucks t on t.id = l.truck_id
          where l.id = $1`,
        [loadId],
      );
      if (!row) throw new Error("Load not found.");
      if (!row.driver_email) throw new Error("Assigned driver has no email address. Ask via Telegram or portal instead.");
      const [mb] = await q<{ c: number }>("select count(*)::int c from mailboxes where active");
      if (!mb?.c) throw new Error("Turn on a Gmail mailbox in Admin -> Email first.");
      const [again] = await q("select 1 from outbound_emails where kind = 'pod_chaser' and recipient = lower($1) and subject = $2 and status in ('queued','sending','sent') and created_at > now() - interval '12 hours'", [row.driver_email, `POD needed: Load #${row.load_ref}`]);
      if (again) throw new Error("The driver already got this reminder today.");
      sentTo = row.driver_email;
      const lane = [row.origin_city, row.origin_state].filter(Boolean).join(", ") + " -> " + [row.dest_city, row.dest_state].filter(Boolean).join(", ");
      const body = [
        `Hi ${row.driver_name ?? "Driver"},`,
        "",
        `Please send clear photos or a PDF of the signed BOL/POD for Load #${row.load_ref} (${lane}${row.unit_no ? ` · TRK ${row.unit_no}` : ""}).`,
        "You can upload it directly in the ABN Driver Portal or reply in our dispatch Telegram group.",
        "",
        "Thank you,",
        "Dispatch",
      ].join("\n");
      await q(
        "insert into outbound_emails (recipient, kind, subject, body_text) values ($1, 'pod_chaser', $2, $3)",
        [row.driver_email, `POD needed: Load #${row.load_ref}`, body],
      );
      await q(
        "insert into load_events (load_id, kind, body, source) values ($1, 'note', $2, 'dispatch')",
        [loadId, `Queued signed POD reminder email to ${row.driver_name ?? row.driver_email}`],
      );
    }, "dispatch.edit");
  } catch (e) {
    rethrowNext(e);
    back(`/dispatch/loads/${loadId}`, (e as Error).message, true);
  }
  revalidatePath(`/dispatch/loads/${loadId}`);
  back(`/dispatch/loads/${loadId}`, `Queued POD reminder email to ${sentTo}.`);
}
