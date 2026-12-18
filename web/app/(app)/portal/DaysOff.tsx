"use client";
import { KeepForm } from "@/components/KeepForm";
import { askTimeOff, cancelMyTimeOff } from "../time-off/actions";
import { pt, type PortalLang } from "./i18n";

export type MyDaysOff = { id: number; days: string; status: string; answer: string | null };

export function DaysOff({
  items,
  today,
  lang = "en",
}: {
  items: MyDaysOff[];
  today: string;
  lang?: PortalLang;
}) {
  const statusLabel = (s: string): [string, string] => {
    if (s === "requested") return [pt("waitingOffice", lang), "med"];
    if (s === "approved") return [pt("approvedBadge", lang), "ok"];
    if (s === "declined") return [pt("notApproved", lang), "high"];
    return [s, ""];
  };
  return (
    <div className="panel">
      <h2>{pt("daysOffTitle", lang)}</h2>
      {items.map((x) => {
        const [lbl, cls] = statusLabel(x.status);
        return (
          <div key={x.id} className="row small" style={{ justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
            <span>
              <b>{x.days}</b> <span className={`badge ${cls}`}>{lbl}</span>
              {x.answer && <div className="muted">{x.answer}</div>}
            </span>
            {x.status !== "declined" && (
              <form action={cancelMyTimeOff.bind(null, x.id)}>
                <button className="small min-h-[36px]">{pt("cancelBtn", lang)}</button>
              </form>
            )}
          </div>
        );
      })}
      <details className="mt">
        <summary className="small py-1" style={{ cursor: "pointer", color: "var(--accent)" }}>
          {pt("askDaysOff", lang)}
        </summary>
        <KeepForm action={askTimeOff} submit={pt("sendToOffice", lang)} className="stack mt" clear>
          <div className="field">
            <label htmlFor="off-from">{pt("firstDay", lang)}</label>
            <input id="off-from" type="date" name="from_on" min={today} required />
          </div>
          <div className="field">
            <label htmlFor="off-to">{pt("lastDay", lang)}</label>
            <input id="off-to" type="date" name="to_on" min={today} />
          </div>
          <div className="field">
            <label htmlFor="off-note">{pt("noteOptional", lang)}</label>
            <input id="off-note" name="note" maxLength={500} />
          </div>
        </KeepForm>
      </details>
    </div>
  );
}
