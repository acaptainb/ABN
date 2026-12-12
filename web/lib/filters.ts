import { resolveMonth } from "./format";

export type Filters = { entityId: number | null; month: string; monthEnd: string; m: string };

type SP = Record<string, string | string[] | undefined>;
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function readFilters(sp: SP): Filters {
  const co = one(sp.co);
  const month = resolveMonth(one(sp.m));
  const d = new Date(month + "T12:00:00");
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return {
    entityId: co && /^\d+$/.test(co) ? Number(co) : null,
    month,
    monthEnd: `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`,
    m: month.slice(0, 7),
  };
}

/** Build a link that keeps the current filters. */
export function href(path: string, sp: SP, extra: Record<string, string | number | null | undefined> = {}) {
  const p = new URLSearchParams();
  for (const k of ["co", "m"]) {
    const v = one(sp[k]);
    if (v) p.set(k, v);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v == null || v === "") p.delete(k);
    else p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}
