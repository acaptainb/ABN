"use client";
import { KeepForm } from "@/components/KeepForm";
import { askTimeOff, cancelMyTimeOff } from "../time-off/actions";

export type MyDaysOff = { id: number; days: string; status: string; answer: string | null };
const LABEL: Record<string, [string, string]> = { requested: ["waiting for the office", "med"], approved: ["approved", "ok"], declined: ["not approved", "high"] };

export function DaysOff({ items, today }: { items: MyDaysOff[]; today: string }) {
  return (
    <div className="panel">
      <h2>Days off</h2>
      {items.map((x) => (
        <div key={x.id} className="row small" style={{ justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
          <span><b>{x.days}</b> <span className={`badge ${LABEL[x.status]?.[1] ?? ""}`}>{LABEL[x.status]?.[0] ?? x.status}</span>{x.answer && <div className="muted">{x.answer}</div>}</span>
          {x.status !== "declined" && <form action={cancelMyTimeOff.bind(null, x.id)}><button className="small min-h-[36px]">Cancel</button></form>}
        </div>))}
      <details className="mt">
        <summary className="small py-1" style={{ cursor: "pointer", color: "var(--accent)" }}>Ask for days off</summary>
        <KeepForm action={askTimeOff} submit="Send to the office" className="stack mt" clear>
          <div className="field"><label htmlFor="off-from">First day</label><input id="off-from" type="date" name="from_on" min={today} required /></div>
          <div className="field"><label htmlFor="off-to">Last day (empty = one day)</label><input id="off-to" type="date" name="to_on" min={today} /></div>
          <div className="field"><label htmlFor="off-note">Note (optional)</label><input id="off-note" name="note" maxLength={500} /></div>
        </KeepForm>
      </details>
    </div>
  );
}
