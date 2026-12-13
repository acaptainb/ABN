import "server-only";
import type { Q } from "@/lib/db";
import type { Section } from "@/lib/admin-config";

export type RefOptions = Record<string, { id: number | string; label: string; group?: string }[]>;

export async function loadRefOptions(q: Q, sec: Section, activeOnly = false): Promise<RefOptions> {
  const out: RefOptions = {};
  for (const f of sec.fields) {
    if (f.type === "perms") {
      out[f.name] = (await q<{ area: string; action: string; label: string }>(
        "select area, action, label from permission_catalog order by sort")).map((r) => ({ id: `${r.area}.${r.action}`, label: r.action, group: r.label.split(" — ")[0] }));
      continue;
    }
    if (f.type !== "ref" || !f.ref) continue;
    const hasActive = ["entities", "trucks", "people", "categories", "pay_tiers"].includes(f.ref.table);
    const activeCol = hasActive ? "active desc," : "";
    const conds = [f.ref.where, activeOnly && hasActive ? "active" : null].filter(Boolean);
    out[f.name] = await q<{ id: number; label: string }>(
      `select "${f.ref.pk ?? "id"}" as id, (${f.ref.label})::text as label from "${f.ref.table}" ${conds.length ? `where ${conds.join(" and ")}` : ""} order by ${activeCol} 2`,
    );
  }
  return out;
}

/** List query: every column plus a readable label for each reference. */
export function listSql(sec: Section, search: boolean, activeOnly: boolean) {
  const refs = sec.fields
    .filter((f) => f.type === "ref" && f.ref)
    .map((f) => `(select (${f.ref!.label})::text from "${f.ref!.table}" r where r."${f.ref!.pk ?? "id"}" = t."${f.name}") as "${f.name}__label"`);
  const where: string[] = [];
  if (search && sec.search?.length) where.push(`(${sec.search.map((c) => `t."${c}"::text ilike $1`).join(" or ")})`);
  if (activeOnly && sec.archive === "active") where.push("t.active");
  if (activeOnly && sec.archive === "end_date") where.push("(t.end_date is null or t.end_date >= current_date)");
  return `select t.*${refs.length ? ", " + refs.join(", ") : ""} from "${sec.table}" t
          ${where.length ? "where " + where.join(" and ") : ""} order by ${sec.orderBy} limit 500`;
}
