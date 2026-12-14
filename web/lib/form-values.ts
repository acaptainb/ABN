// Reading form fields on the server. Wrong input throws a sentence the person can act on.
type V = FormDataEntryValue | null;
export const text = (v: V, max = 4000) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;
export const id = (v: V) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);
export const on = (v: V) => v === "on";
export function day(v: V, label: string): string | null {
  const s = text(v);
  if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${label} isn't a date.`);
  return s;
}
/** <input type="datetime-local">: company time, without a zone. Pair with `$n::timestamp at time zone app.org_tz()`. */
export function localTime(v: V, label: string): string | null {
  const s = text(v);
  if (s && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) throw new Error(`${label} isn't a date and time.`);
  return s;
}
export function whole(v: V, label: string): number {
  const s = (text(v) ?? "0").replace(/,/g, "");
  if (!/^\d{1,9}$/.test(s)) throw new Error(`${label} must be a whole number.`);
  return Number(s);
}
export function cents(v: V, label: string): number {
  const s = (text(v) ?? "0").replace(/[$,\s]/g, "");
  if (!/^\d{1,11}(\.\d{1,2})?$/.test(s)) throw new Error(`${label} must be a dollar amount like 450.00.`);
  const [w, f = ""] = s.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
}
export function state(v: V): string | null {
  const s = text(v)?.toUpperCase() ?? null;
  if (s && !/^[A-Z]{2}$/.test(s)) throw new Error("State must be two letters, like OH.");
  return s;
}
/** redirect() works by throwing, so a catch around an action must let it pass. */
export const message = (e: unknown) => (e as Error).message.split("\n")[0];
