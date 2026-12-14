import Link from "next/link";
import type { Q } from "@/lib/db";
import { KeepForm } from "@/components/KeepForm";
import { saveAccident, saveInspection, voidRecord } from "./actions";

export type Todo = { accident_id: number | null; inspection_id: number | null; label: string; item: string; what: string; rule: string; due: string; overdue: boolean };
export const TODO_SQL = `select accident_id, inspection_id, label, item, what, rule, to_char(due_at at time zone app.org_tz(), 'Mon FMDD, FMHH12:MI AM') due, overdue from safety_todo`;

export type Option = { id: number; label: string };
export async function options(q: Q, truckId: number | null = null, personId: number | null = null) {
  return {
    trucks: await q<Option>("select id, unit_no label from trucks where active or id = $1 order by unit_no", [truckId]),
    people: await q<Option>("select id, full_name label from people where (active and role in ('driver','owner')) or id = $1 order by full_name", [personId]),
  };
}
type Options = Awaited<ReturnType<typeof options>>;

export function TodoList({ items, links = true }: { items: Todo[]; links?: boolean }) {
  if (!items.length) return <p className="muted">Nothing open.</p>;
  return (
    <table><tbody>{items.map((t) => (
      <tr key={`${t.item}${t.accident_id ?? ""}-${t.inspection_id ?? ""}`}>
        <td>{links ? <Link href={t.accident_id ? `/safety/accidents/${t.accident_id}` : `/safety/inspections/${t.inspection_id}`}>{t.what}</Link> : t.what}
          <div className="small faint">{links ? `${t.label} · ` : ""}{t.rule}</div></td>
        <td className="small" style={{ whiteSpace: "nowrap" }}><span className={t.overdue ? "badge high" : "muted"}>{t.overdue ? "was due " : "by "}{t.due}</span></td>
      </tr>))}</tbody></table>
  );
}

const Pick = ({ name, label, list, value }: { name: string; label: string; list: Option[]; value: number | null }) => (
  <div className="field"><label htmlFor={name}>{label}</label>
    <select id={name} name={name} defaultValue={value ?? ""}><option value="">Not known</option>{list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></div>
);
const Text = ({ name, label, value, hint, ...rest }: { name: string; label: string; value?: string | number | null; hint?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "name">) => (
  <div className="field"><label htmlFor={name}>{label}</label><input id={name} name={name} defaultValue={value ?? ""} {...rest} />{hint && <span className="hint">{hint}</span>}</div>
);
const Check = ({ name, label, value }: { name: string; label: string; value: boolean }) => (
  <label className="check"><input type="checkbox" name={name} defaultChecked={value} /> {label}</label>
);

export type Accident = {
  id: number; occurred: string; place: string | null; city: string | null; state: string | null; truck_id: number | null; person_id: number | null; load_id: number | null; load_ref: string | null; trailer: string | null;
  description: string; fatalities: number; injuries: number; medical_away: boolean; tow_away: boolean; hazmat_released: boolean; driver_cited: boolean | null; other_party: string | null; police_report: string | null;
  alcohol: string | null; drug: string | null; test_note: string | null; preventable: string; claim_number: string | null; claim_status: string; our_cost_cents: number; notes: string | null; source: string;
  void_reason: string | null; dot_recordable: boolean; test_required: boolean;
};

export function AccidentForm({ a, o, now, edit }: { a?: Accident; o: Options; now: string; edit: boolean }) {
  return (
    <KeepForm action={saveAccident.bind(null, a?.id ?? null)} submit={a ? "Save" : "Save accident"} disabled={!edit}>
      <Text name="occurred_at" label="When (company time)" type="datetime-local" value={a?.occurred ?? now} max={now} required />
      <Text name="load_ref" label="Load number (if loaded)" value={a?.load_ref} />
      <Pick name="truck_id" label="Truck" list={o.trucks} value={a?.truck_id ?? null} />
      <Pick name="person_id" label="Our driver" list={o.people} value={a?.person_id ?? null} />
      <Text name="place" label="Place" value={a?.place} placeholder="I-80 mile 12, or the facility" />
      <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
        <div style={{ flex: 1 }}><Text name="city" label="City or nearest town" value={a?.city} /></div>
        <div style={{ width: 70 }}><Text name="state" label="State" value={a?.state} maxLength={2} pattern="[A-Za-z]{2}" title="Two letters, like OH" /></div>
      </div>
      <div className="field full"><label htmlFor="description">What happened</label><textarea id="description" name="description" rows={4} defaultValue={a?.description} required /></div>
      <Text name="injuries" label="People injured" type="number" min={0} value={a?.injuries ?? 0} />
      <Text name="fatalities" label="Deaths" type="number" min={0} value={a?.fatalities ?? 0} />
      <div className="full stack" style={{ gap: 8 }}>
        <Check name="medical_away" label="Someone was taken for medical treatment right away" value={a?.medical_away ?? false} />
        <Check name="tow_away" label="A vehicle was disabled and had to be towed" value={a?.tow_away ?? false} />
        <Check name="hazmat_released" label="Hazardous material was released (fuel from the vehicles’ own tanks doesn’t count)" value={a?.hazmat_released ?? false} />
      </div>
      <div className="field"><label htmlFor="driver_cited">Did our driver get a ticket for a moving violation?</label>
        <select id="driver_cited" name="driver_cited" defaultValue={a?.driver_cited == null ? "" : a.driver_cited ? "yes" : "no"}><option value="">Not known yet</option><option value="no">No</option><option value="yes">Yes</option></select></div>
      <Text name="police_report" label="Police report number" value={a?.police_report} />
      <Text name="trailer" label="Trailer" value={a?.trailer} />
      <Text name="other_party" label="Other people and vehicles" value={a?.other_party} placeholder="Names, plates, insurance" />
      {a && <>
        <h3 className="full" style={{ margin: "6px 0 0" }}>Testing</h3>
        <Text name="alcohol_test_at" label="Alcohol test done" type="datetime-local" value={a.alcohol} />
        <Text name="drug_test_at" label="Drug test done" type="datetime-local" value={a.drug} />
        <div className="full"><Text name="test_note" label="If a test was late or not done: why" value={a.test_note} hint="Only times and reasons here. Keep the results in the driver’s confidential file." /></div>
        <h3 className="full" style={{ margin: "6px 0 0" }}>After</h3>
        <div className="field"><label htmlFor="preventable">Could our driver have prevented it?</label>
          <select id="preventable" name="preventable" defaultValue={a.preventable}><option value="undecided">Not decided yet</option><option value="yes">Yes, preventable</option><option value="no">No</option></select></div>
        <div className="field"><label htmlFor="claim_status">Insurance claim</label>
          <select id="claim_status" name="claim_status" defaultValue={a.claim_status}><option value="none">No claim</option><option value="open">Open</option><option value="closed">Closed</option></select></div>
        <Text name="claim_number" label="Claim number" value={a.claim_number} />
        <Text name="our_cost" label="Paid by us ($)" inputMode="decimal" value={(a.our_cost_cents / 100).toFixed(2)} hint="Deductible and damage. For this file only: enter the bill under Expenses as usual." />
        <div className="field full"><label htmlFor="notes">Notes</label><textarea id="notes" name="notes" rows={3} defaultValue={a.notes ?? ""} /></div>
      </>}
    </KeepForm>
  );
}

export type Inspection = { id: number; inspected_on: string; report_number: string | null; level: number | null; place: string | null; state: string; truck_id: number | null; person_id: number | null; trailer: string | null; certified_on: string | null; notes: string | null; void_reason: string | null };
export const LEVELS: [number, string][] = [[1, "I: full inspection"], [2, "II: walk-around"], [3, "III: driver and papers only"], [4, "IV: special study"], [5, "V: vehicle only"], [6, "VI: radioactive loads"], [7, "VII: state program"], [8, "VIII: electronic"]];

export function InspectionForm({ i, o, today, edit }: { i?: Inspection; o: Options; today: string; edit: boolean }) {
  return (
    <KeepForm action={saveInspection.bind(null, i?.id ?? null)} submit={i ? "Save" : "Save and add violations"} disabled={!edit}>
      <Text name="inspected_on" label="Date" type="date" value={i?.inspected_on ?? today} max={today} required />
      <Text name="report_number" label="Report number" value={i?.report_number} />
      <div className="field"><label htmlFor="level">Level</label><select id="level" name="level" defaultValue={i?.level ?? ""}><option value="">Not known</option>{LEVELS.map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select></div>
      <Text name="state" label="State" value={i?.state} maxLength={2} pattern="[A-Za-z]{2}" title="Two letters, like OH" required />
      <Pick name="truck_id" label="Truck" list={o.trucks} value={i?.truck_id ?? null} />
      <Pick name="person_id" label="Driver" list={o.people} value={i?.person_id ?? null} />
      <Text name="place" label="Place" value={i?.place} placeholder="Scale house, highway" />
      <Text name="trailer" label="Trailer" value={i?.trailer} />
      {i && <Text name="certified_on" label="Repairs done and report signed on" type="date" value={i.certified_on} min={i.inspected_on} max={today} />}
      <div className="field full"><label htmlFor="notes">Notes</label><textarea id="notes" name="notes" rows={2} defaultValue={i?.notes ?? ""} /></div>
    </KeepForm>
  );
}

export function VoidForm({ kind, recordId }: { kind: "accident" | "inspection"; recordId: number }) {
  return (
    <details className="panel">
      <summary className="small" style={{ cursor: "pointer" }}>Entered by mistake?</summary>
      <p className="small muted mt">It leaves every list and count. The entry and your reason stay in the audit log.</p>
      <KeepForm action={voidRecord.bind(null, kind, recordId)} submit={`Remove this ${kind}`} className="stack mt">
        <div className="field"><label htmlFor="reason">Reason</label><input id="reason" name="reason" minLength={5} required /></div>
      </KeepForm>
    </details>
  );
}
