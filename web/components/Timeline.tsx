import Link from "next/link";
import { db } from "@/lib/auth";
import { moneyExact, timeOnly } from "@/lib/format";

type Row = { at: Date; cursor: string; kind: string; title: string; detail: string | null; amount_cents: number | null; href: string };
const KIND: Record<string, [string, string]> = {
  load: ["Load", "info"], fuel: ["Fuel", ""], repair: ["Repair", "med"], accident: ["Accident", "high"], inspection: ["Inspection", "med"], alert: ["Alert", "high"], telegram: ["Telegram", "info"], document: ["Paper", ""], time_off: ["Days off", "ok"],
};
// entered as a day, without a time: never show one
const DAY_ONLY = new Set(["load", "repair", "inspection", "time_off"]);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Everything that happened with one truck or driver. The database leaves out what the reader's role may not see. */
export async function Timeline({ subject, id, path, sp }: { subject: "truck" | "person"; id: number; path: string; sp: Record<string, string | string[] | undefined> }) {
  const kind = KIND[one(sp.show) ?? ""] ? one(sp.show)! : "", raw = one(sp.before) ?? "", before = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(raw) ? raw : null;
  const col = subject === "truck" ? "truck_id" : "person_id";
  const d = await db(async (q) => ({
    tz: (await q<{ tz: string }>("select app.org_tz() tz"))[0].tz,
    rows: await q<Row>(
      `select at, (at at time zone 'UTC')::text as cursor, kind, title, detail, amount_cents, href from timeline
        where ${col} = $1 and ($2 = '' or kind = $2) and ($3::timestamp is null or at < $3::timestamp at time zone 'UTC') order by at desc, href limit 61`, [id, kind, before]),
  }));
  const link = (extra: Record<string, string>) => `${path}?${new URLSearchParams({ tab: "timeline", ...(kind ? { show: kind } : {}), ...extra })}`;
  const rows = d.rows.slice(0, 60), kinds = Object.entries(KIND).filter(([k]) => subject === "person" ? !["fuel", "repair"].includes(k) : k !== "time_off");
  return (
    <div className="panel">
      <div className="row small" style={{ marginBottom: 8 }}>
        <Link href={`${path}?tab=timeline`} className={`badge ${kind ? "" : "info"}`}>Everything</Link>
        {kinds.map(([k, [l]]) => <Link key={k} href={`${path}?tab=timeline&show=${k}`} className={`badge ${kind === k ? "info" : ""}`}>{l}</Link>)}
      </div>
      {rows.length === 0 ? <p className="muted">Nothing here yet.</p> : (
        <div className="table-wrap"><table><tbody>{rows.map((r, i) => (
          <tr key={i}>
            <td className="small muted" style={{ whiteSpace: "nowrap", verticalAlign: "top" }}>{r.at.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: d.tz })}{!DAY_ONLY.has(r.kind) && <div className="faint">{timeOnly(r.at, d.tz)}</div>}</td>
            <td style={{ verticalAlign: "top" }}><span className={`badge ${KIND[r.kind]?.[1] ?? ""}`}>{KIND[r.kind]?.[0] ?? r.kind}</span></td>
            <td>{r.href.startsWith("/api/") ? <a href={r.href} target="_blank" rel="noreferrer">{r.title}</a> : <Link href={r.href}>{r.title}</Link>}{r.detail && <div className="small muted" style={{ overflowWrap: "anywhere" }}>{r.detail}</div>}</td>
            <td className="num">{r.amount_cents ? moneyExact(r.amount_cents) : ""}</td>
          </tr>))}</tbody></table></div>)}
      {d.rows.length > 60 && <Link className="btn small mt" href={link({ before: rows[59].cursor })}>Older</Link>}
      {before && <Link className="btn small mt" style={{ marginLeft: 8 }} href={link({})}>Back to the newest</Link>}
    </div>
  );
}
