"use client";
import { useEffect, useState } from "react";
import { IconPlus, IconTrash, IconArrowUp } from "@tabler/icons-react";
import { checkAssignmentAction, checkLoadRate } from "./actions";

type Opt = { id: number; label: string };
type Truck = Opt & { driver_id: number | null; trailer_id?: number | null };
export type StopIn = { kind: string; facility: string; address: string; city: string; state: string; zip: string; appt_start: string; appt_end: string; notes: string };
export type LoadIn = {
  load_number: string; customer_id: number | null; entity_id: number | null; truck_id: number | null; trailer_id?: number | null; person_id: number | null;
  rate: string; equipment: string; weight_lbs: string; commodity: string; instructions: string; reference_numbers: string; loaded_miles: string;
  reefer_temp_f?: string; reefer_mode?: string; precool_required?: boolean; seal_number?: string;
  rate_con?: string; short_pay_reason?: string; pod_hold_pay?: boolean; pod_verified?: boolean;
  stops: StopIn[];
};

const blank = (kind: string): StopIn => ({ kind, facility: "", address: "", city: "", state: "", zip: "", appt_start: "", appt_end: "", notes: "" });

export function LoadForm({
  action, initial, entities, customers, trucks, trailers = [], people, submit, hidden, loadId, isOwner = false,
}: {
  action: (fd: FormData) => void; initial?: LoadIn; entities: Opt[]; customers: Opt[]; trucks: Truck[]; trailers?: Opt[]; people: Opt[]; submit: string;
  hidden?: Record<string, string>; loadId?: number; isOwner?: boolean;
}) {
  const [stops, setStops] = useState<StopIn[]>(initial?.stops?.length ? initial.stops : [blank("pickup"), blank("delivery")]);
  const [truck, setTruck] = useState<string>(initial?.truck_id ? String(initial.truck_id) : "");
  const [trailer, setTrailer] = useState<string>(initial?.trailer_id ? String(initial.trailer_id) : "");
  const [person, setPerson] = useState<string>(initial?.person_id ? String(initial.person_id) : "");
  const [rateVal, setRateVal] = useState<string>(initial?.rate ?? "");
  const [milesVal, setMilesVal] = useState<string>(initial?.loaded_miles ?? "");
  const [equipmentVal, setEquipmentVal] = useState<string>(initial?.equipment ?? "");
  const [rateCheck, setRateCheck] = useState<Awaited<ReturnType<typeof checkLoadRate>>>(null);
  const [assignCheck, setAssignCheck] = useState<Awaited<ReturnType<typeof checkAssignmentAction>>>(null);
  const [allowAnyway, setAllowAnyway] = useState(false);
  const set = (i: number, k: keyof StopIn, v: string) => setStops((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const move = (i: number) => setStops((xs) => { const c = [...xs]; [c[i - 1], c[i]] = [c[i], c[i - 1]]; return c; });

  const firstStop = stops.find((s) => s.kind === "pickup") ?? stops[0];
  const lastStop = [...stops].reverse().find((s) => s.kind === "delivery") ?? stops[stops.length - 1];
  const fromCity = firstStop?.city ?? "";
  const fromState = firstStop?.state ?? "";
  const toCity = lastStop?.city ?? "";
  const toState = lastStop?.state ?? "";
  const pickupDate = firstStop?.appt_start ? firstStop.appt_start.slice(0, 10) : "";
  const deliveryDate = lastStop?.appt_end ? lastStop.appt_end.slice(0, 10) : lastStop?.appt_start ? lastStop.appt_start.slice(0, 10) : "";

  useEffect(() => {
    if (!truck && !person) {
      return;
    }
    const t = setTimeout(async () => {
      const res = await checkAssignmentAction({
        truckId: truck ? Number(truck) : null,
        personId: person ? Number(person) : null,
        pickupDate: pickupDate || null,
        deliveryDate: deliveryDate || null,
        loadId: loadId ?? null,
      });
      setAssignCheck(res);
    }, 250);
    return () => clearTimeout(t);
  }, [truck, person, pickupDate, deliveryDate, loadId]);

  useEffect(() => {
    const cleaned = rateVal.replace(/[$,\s]/g, "");
    const numRate = Number(cleaned);
    if (!cleaned || !Number.isFinite(numRate) || numRate <= 0) {
      return;
    }
    const numMiles = milesVal ? Number(milesVal) : null;
    const t = setTimeout(async () => {
      const res = await checkLoadRate({
        rate_cents: Math.round(numRate * 100),
        miles: numMiles && Number.isFinite(numMiles) ? numMiles : null,
        from_city: fromCity,
        from_state: fromState,
        to_city: toCity,
        to_state: toState,
        equipment: equipmentVal,
      });
      setRateCheck(res);
    }, 350);
    return () => clearTimeout(t);
  }, [rateVal, milesVal, equipmentVal, fromCity, fromState, toCity, toState]);

  return (
    <form action={action} className="stack">
      {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="panel">
        <h2>Load</h2>
        <div className="form mt">
          <div className="field"><label htmlFor="load_number">Load number *</label><input id="load_number" name="load_number" defaultValue={initial?.load_number} placeholder="Broker reference or your own" required /></div>
          <div className="field"><label htmlFor="customer_id">Customer / broker</label>
            <select id="customer_id" name="customer_id" defaultValue={initial?.customer_id ?? ""}><option value="">—</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
            <span className="hint"><a href="/admin/customers/new" target="_blank">+ Add a customer</a></span></div>
          <div className="field"><label htmlFor="entity_id">Runs under *</label>
            <select id="entity_id" name="entity_id" defaultValue={initial?.entity_id ?? (entities.length === 1 ? entities[0].id : "")} required><option value="" disabled>Choose company…</option>{entities.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></div>
          <div className="field">
            <label htmlFor="rate">Rate ($) *</label>
            <input id="rate" name="rate" inputMode="decimal" placeholder="2450.00" value={rateVal} onChange={(e) => { setRateVal(e.target.value); if (!e.target.value.trim()) setRateCheck(null); }} required />
            {rateCheck && (
              <>
                {rateCheck.floor_per_mile_cents > 0 && (
                  <span className={`hint font-mono text-[11px] ${rateCheck.covers_costs ? "text-emerald-400" : "text-rose-400"}`}>
                    {rateCheck.covers_costs
                      ? `Covers costs · $${(rateCheck.rate_per_mile_cents / 100).toFixed(2)}/mi vs $${(rateCheck.floor_per_mile_cents / 100).toFixed(2)} floor (${rateCheck.miles} mi · ${rateCheck.miles_from})`
                      : `Below break-even · $${(rateCheck.rate_per_mile_cents / 100).toFixed(2)}/mi vs $${(rateCheck.floor_per_mile_cents / 100).toFixed(2)} floor (short $${(rateCheck.short_cents / 100).toFixed(0)} on ${rateCheck.miles} mi)`}
                  </span>
                )}
                {rateCheck.lane_floor && (
                  <span className={`hint font-mono text-[11px] ${rateCheck.lane_floor.passes ? "text-emerald-400" : "text-amber-400"}`}>
                    {rateCheck.lane_floor.passes
                      ? `Lane floor ${rateCheck.lane_floor.lane} OK (min $${(rateCheck.lane_floor.required_cents / 100).toFixed(0)})`
                      : `Below lane floor ${rateCheck.lane_floor.lane} · min $${(rateCheck.lane_floor.required_cents / 100).toFixed(0)} (short $${(rateCheck.lane_floor.short_cents / 100).toFixed(0)})`}
                  </span>
                )}
              </>
            )}
          </div>
          <div className="field"><label htmlFor="truck_id">Truck</label>
            <select id="truck_id" name="truck_id" value={truck} onChange={(e) => {
              setTruck(e.target.value);
              const t = trucks.find((x) => String(x.id) === e.target.value);
              if (t?.driver_id && !person) setPerson(String(t.driver_id));
              if (t?.trailer_id && !trailer) setTrailer(String(t.trailer_id));
            }}><option value="">Not assigned yet</option>{trucks.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></div>
          <div className="field"><label htmlFor="trailer_id">Trailer</label>
            <select id="trailer_id" name="trailer_id" value={trailer} onChange={(e) => setTrailer(e.target.value)}>
              <option value="">Not assigned yet</option>
              {trailers.map((tr) => <option key={tr.id} value={tr.id}>{tr.label}</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="person_id">Driver</label>
            <select id="person_id" name="person_id" value={person} onChange={(e) => setPerson(e.target.value)}><option value="">Not assigned yet</option>{people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
            <span className="hint">Picking a truck fills in its current driver</span></div>
          {(truck || person) && assignCheck && (assignCheck.blockers.length > 0 || assignCheck.warnings.length > 0) && (
            <div className="field full" style={{ padding: 10, borderRadius: 6, border: "1px solid var(--line)", background: "rgba(255,255,255,0.02)" }}>
              {assignCheck.blockers.map((b) => (
                <div key={b} className="small text-rose-400">✕ {b}</div>
              ))}
              {assignCheck.warnings.map((w) => (
                <div key={w} className="small text-amber-400">! {w}</div>
              ))}
              {assignCheck.blockers.length > 0 && isOwner && (
                <div className="mt" style={{ paddingTop: 8, borderTop: "1px solid var(--line)" }}>
                  <label className="check small">
                    <input type="checkbox" checked={allowAnyway} onChange={(e) => setAllowAnyway(e.target.checked)} /> Allow anyway (owner override — logged on load timeline)
                  </label>
                  {allowAnyway && (
                    <div className="field mt">
                      <label htmlFor="override_reason">Override reason *</label>
                      <input id="override_reason" name="override_reason" minLength={5} required placeholder="Reason for assigning with expired paper (5+ chars)…" />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="field"><label htmlFor="equipment">Equipment</label><input id="equipment" name="equipment" placeholder="Reefer 53', Dry van…" value={equipmentVal} onChange={(e) => setEquipmentVal(e.target.value)} /></div>
          <div className="field"><label htmlFor="loaded_miles">Loaded miles</label><input id="loaded_miles" name="loaded_miles" inputMode="numeric" value={milesVal} onChange={(e) => setMilesVal(e.target.value)} /></div>
          <div className="field"><label htmlFor="commodity">Commodity</label><input id="commodity" name="commodity" defaultValue={initial?.commodity} /></div>
          <div className="field"><label htmlFor="weight_lbs">Weight (lbs)</label><input id="weight_lbs" name="weight_lbs" inputMode="numeric" defaultValue={initial?.weight_lbs} /></div>
          <div className="field full"><label htmlFor="reference_numbers">Reference numbers</label><input id="reference_numbers" name="reference_numbers" placeholder="PO, BOL, pickup #…" defaultValue={initial?.reference_numbers} /></div>
          <div className="field full"><label htmlFor="instructions">Instructions for the driver</label><textarea id="instructions" name="instructions" defaultValue={initial?.instructions} /></div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>Reefer, Rate Con &amp; Pay Protection</h2><span className="muted small">Optional cold-chain, seal, and POD hold controls</span></div>
        <div className="form mt">
          <div className="field"><label htmlFor="reefer_temp_f">Reefer temp (°F)</label><input id="reefer_temp_f" name="reefer_temp_f" inputMode="numeric" placeholder="e.g. 34 or -10" defaultValue={initial?.reefer_temp_f} /></div>
          <div className="field"><label htmlFor="reefer_mode">Reefer mode</label>
            <select id="reefer_mode" name="reefer_mode" defaultValue={initial?.reefer_mode ?? ""}>
              <option value="">Not reefer / N/A</option>
              <option value="continuous">Continuous</option>
              <option value="cycle">Start-stop cycle</option>
            </select>
          </div>
          <div className="field"><label htmlFor="seal_number">Seal number</label><input id="seal_number" name="seal_number" placeholder="Trailer seal #" defaultValue={initial?.seal_number} /></div>
          <div className="field"><label htmlFor="rate_con">Original rate con ($)</label><input id="rate_con" name="rate_con" inputMode="decimal" placeholder="If different from final rate" defaultValue={initial?.rate_con} /></div>
          <div className="field full"><label htmlFor="short_pay_reason">Short-pay reason (if paid below rate con)</label><input id="short_pay_reason" name="short_pay_reason" placeholder="e.g. Late fee, missing lumper receipt, OS&D claim…" defaultValue={initial?.short_pay_reason} /></div>
          <div className="field"><label className="check small"><input type="checkbox" name="precool_required" defaultChecked={Boolean(initial?.precool_required)} /> Pre-cool required before loading</label></div>
          <div className="field"><label className="check small"><input type="checkbox" name="pod_hold_pay" defaultChecked={Boolean(initial?.pod_hold_pay)} /> Hold driver pay until signed POD verified</label></div>
          <div className="field"><label className="check small"><input type="checkbox" name="pod_verified" defaultChecked={Boolean(initial?.pod_verified)} /> Signed POD verified</label></div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>Stops</h2><span className="muted small">Times are company time (Central)</span></div>
        <div className="stack">
          {stops.map((x, i) => (
            <div key={i} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12 }}>
              <div className="row" style={{ marginBottom: 10 }}>
                <span className="badge info font-mono">#{i + 1}</span>
                <select name="stop_kind" value={x.kind} onChange={(e) => set(i, "kind", e.target.value)} aria-label="Stop type">
                  <option value="pickup">Pickup</option><option value="delivery">Delivery</option><option value="stop">Other stop</option>
                </select>
                <span className="spacer" />
                {i > 0 && <button type="button" className="small" onClick={() => move(i)} aria-label="Move up"><IconArrowUp size={14} /></button>}
                {stops.length > 2 && <button type="button" className="small danger" onClick={() => setStops((xs) => xs.filter((_, j) => j !== i))} aria-label="Remove stop"><IconTrash size={14} /></button>}
              </div>
              <div className="form" style={{ maxWidth: "none", gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
                <div className="field" style={{ gridColumn: "span 2" }}><label>Facility</label><input name="stop_facility" aria-label={`Stop ${i + 1} facility`} value={x.facility} onChange={(e) => set(i, "facility", e.target.value)} /></div>
                <div className="field" style={{ gridColumn: "span 2" }}><label>Address</label><input name="stop_address" aria-label={`Stop ${i + 1} address`} value={x.address} onChange={(e) => set(i, "address", e.target.value)} /></div>
                <div className="field"><label>City *</label><input name="stop_city" aria-label={`Stop ${i + 1} city`} value={x.city} onChange={(e) => set(i, "city", e.target.value)} /></div>
                <div className="field"><label>State *</label><input name="stop_state" aria-label={`Stop ${i + 1} state`} maxLength={2} value={x.state} onChange={(e) => set(i, "state", e.target.value.toUpperCase())} /></div>
                <div className="field"><label>ZIP</label><input name="stop_zip" aria-label={`Stop ${i + 1} ZIP`} value={x.zip} onChange={(e) => set(i, "zip", e.target.value)} /></div>
                <div className="field"><label>Notes</label><input name="stop_notes" aria-label={`Stop ${i + 1} notes`} value={x.notes} onChange={(e) => set(i, "notes", e.target.value)} /></div>
                <div className="field" style={{ gridColumn: "span 2" }}><label>Appointment from</label><input type="datetime-local" name="stop_start" aria-label={`Stop ${i + 1} appointment from`} value={x.appt_start} onChange={(e) => set(i, "appt_start", e.target.value)} /></div>
                <div className="field" style={{ gridColumn: "span 2" }}><label>Appointment to</label><input type="datetime-local" name="stop_end" aria-label={`Stop ${i + 1} appointment to`} value={x.appt_end} onChange={(e) => set(i, "appt_end", e.target.value)} /></div>
              </div>
            </div>
          ))}
          <div className="row">
            <button type="button" onClick={() => setStops((xs) => [...xs, blank("delivery")])}><IconPlus size={15} /> Add stop</button>
          </div>
        </div>
      </div>
      <div className="row"><button className="primary">{submit}</button></div>
    </form>
  );
}
