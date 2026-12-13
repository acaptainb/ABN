import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, num, dateTime, monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { BarList } from "@/components/charts";
import { resolveNow } from "./actions";
import { FuelTable, type FuelFillRow } from "./FuelTable";
import { TollsTable, type TollTxRow } from "./TollsTable";

export const metadata = { title: "Fuel & Tolls" };

export default async function Fuel(props: PageProps<"/fuel">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const tab = sp.tab === "tolls" ? "tolls" : "fuel";
  const flaggedOnly = sp.flagged === "1";
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    mpg: await q<{ truck_id: number; unit_no: string; mpg: number | null; diesel_gallons: number | null; eld_miles: number | null; fuel_cents: number }>(
      `select truck_id, unit_no, mpg::float8, diesel_gallons::float8, eld_miles::float8, fuel_cents from truck_month_pnl
        where month = $1 and ${entityCond("entity_id", 2)} and fuel_cents > 0 order by mpg nulls last`, [f.month, f.entityId]),
    fills: tab === "fuel" ? await q<Omit<FuelFillRow, "ts"> & { ts: Date }>(
      `select f.id, f.ts, t.unit_no, t.id truck_id, f.merchant, f.city, f.state, f.product, f.gallons::float8,
              f.tractor_gal::float8, f.reefer_gal::float8, f.def_gal::float8,
              f.amount_cents, f.card_last4, f.provider, t.tank_capacity_gal::float8 tank,
              (select array_agg(distinct a.rule_code) from alerts a where a.evidence->'fuel_tx_ids' @> to_jsonb(f.id)) flags
         from fuel_tx f left join trucks t on t.id = f.truck_id
        where f.ts >= $1::date and f.ts < ($2::date + 1) and ($3::bigint is null or t.entity_id = $3)
        order by f.ts desc limit 500`, [f.month, f.monthEnd, f.entityId]) : [],
    tolls: tab === "tolls" ? await q<Omit<TollTxRow, "ts"> & { ts: Date }>(
      `select tl.id, tl.ts, tl.has_time, tl.provider, tl.transponder, tl.plate, tl.agency, tl.plaza, tl.state,
              tl.amount_cents, tl.truck_id, t.unit_no
         from toll_tx tl left join trucks t on t.id = tl.truck_id
        where tl.ts >= $1::date and tl.ts < ($2::date + 1) and ($3::bigint is null or t.entity_id = $3)
        order by tl.ts desc limit 500`, [f.month, f.monthEnd, f.entityId]) : [],
    tollTotal: (await q<{ n: number; c: number }>(
      `select count(*)::int n, coalesce(sum(tl.amount_cents), 0)::bigint c
         from toll_tx tl left join trucks t on t.id = tl.truck_id
        where tl.ts >= $1::date and tl.ts < ($2::date + 1) and ($3::bigint is null or t.entity_id = $3)`, [f.month, f.monthEnd, f.entityId]))[0],
    unassigned: await q<{ provider: string; card_last4: string; n: number; total: number; first: Date; last: Date }>(
      `select provider, card_last4, count(*)::int n, sum(amount_cents)::bigint total, min(ts) first, max(ts) last
         from q_unassigned_fuel group by 1, 2 order by 4 desc`),
    cards: await q<{ id: number; provider: string; last4: string; label: string | null; unit_no: string | null; full_name: string | null; status: string }>(
      `select c.id, c.provider, c.last4, c.label, t.unit_no, p.full_name, c.status from fuel_cards c
         left join trucks t on t.id = c.truck_id left join people p on p.id = c.person_id
        where c.status = 'active' or c.end_date >= $1 order by c.status, t.unit_no`, [f.month]),
  }), "fleet.view", "finance.view");
  const withMpg = d.mpg.filter((m) => m.mpg);
  const fleet = withMpg.length ? withMpg.reduce((s, m) => s + Number(m.eld_miles), 0) / withMpg.reduce((s, m) => s + Number(m.diesel_gallons), 0) : null;
  const fills: FuelFillRow[] = (flaggedOnly
    ? d.fills.filter((x) => x.flags?.length || (x.tank && (x.tractor_gal ?? x.gallons ?? 0) > x.tank * 1.05) || !x.truck_id)
    : d.fills
  ).map((x) => ({ ...x, ts: x.ts.toISOString() }));
  const tolls: TollTxRow[] = d.tolls.map((x) => ({ ...x, ts: x.ts.toISOString() }));

  return (
    <>
      <PageHeader title={`Fuel & Tolls · ${monthLabel(f.month)}`} entities={d.entities} />
      {sp.resolved && <div className="success" style={{ marginBottom: 12 }}>Matched {String(sp.resolved)} fills to trucks.</div>}

      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg">
          <Link href={href("/fuel", sp, { tab: null })} className={tab === "fuel" ? "on" : ""}>Fuel &amp; MPG</Link>
          <Link href={href("/fuel", sp, { tab: "tolls" })} className={tab === "tolls" ? "on" : ""}>
            Tolls ({d.tollTotal.n}{d.tollTotal.c ? ` · ${money(Number(d.tollTotal.c))}` : ""})
          </Link>
        </div>
      </div>

      {tab === "tolls" ? (
        <div className="panel">
          <div className="panel-head">
            <h2>Toll transactions</h2>
            <span className="muted small font-mono">{d.tollTotal.n} tolls · {money(Number(d.tollTotal.c))} total (Rule T1 checks)</span>
          </div>
          <TollsTable rows={tolls} />
        </div>
      ) : (
        <>
          {d.unassigned.length > 0 && (
            <div className="panel" style={{ borderColor: "var(--loss)", marginBottom: 12 }}>
              <div className="panel-head">
                <h2>Unassigned fuel <span className="badge high font-mono">{d.unassigned.reduce((s, u) => s + u.n, 0)} fills</span></h2>
                {has(d.u, "imports.create", "fleet.edit") && <form action={resolveNow}><button className="small">Match again</button></form>}
              </div>
              <p className="muted small" style={{ marginTop: -4, marginBottom: 8 }}>These cards aren&apos;t linked to a truck for the dates used. Add the card, then “Match again”.</p>
              <table><tbody>{d.unassigned.map((u) => (
                <tr key={u.provider + u.card_last4}>
                  <td className="mono">{u.provider} ····<b>{u.card_last4}</b></td><td className="muted small mono">{dateTime(u.first)} → {dateTime(u.last)}</td>
                  <td className="num">{u.n} fills</td><td className="num neg">{money(Number(u.total))}</td>
                  <td>{has(d.u, "fleet.create", "fleet.edit") && <Link className="small" href={`/admin/fuel-cards/new?provider=${u.provider}&last4=${u.card_last4}&start_date=${new Date(u.first).toISOString().slice(0, 10)}`}>Link card →</Link>}</td>
                </tr>))}</tbody></table>
            </div>
          )}

          <div className="grid g2">
            <div className="panel">
              <div className="panel-head"><h2>MPG by truck (tractor gal only)</h2><span className="muted small font-mono">fleet {fleet ? fleet.toFixed(2) : "—"}</span></div>
              {d.mpg.length === 0 ? <div className="empty"><b>No fuel this month</b>Import TCS and Mudflap exports.</div> : (
                <BarList
                  format={(v) => (v ? v.toFixed(2) : "no ELD miles")}
                  max={Math.max(8, ...withMpg.map((m) => Number(m.mpg)))}
                  rows={d.mpg.map((m) => ({
                    label: <Link href={href(`/trucks/${m.truck_id}`, sp, { tab: "fuel" })}><span className="font-mono">{m.unit_no}</span> <span className="faint small mono">{num(m.diesel_gallons)} gal · {money(m.fuel_cents)}</span></Link>,
                    value: Number(m.mpg ?? 0),
                    color: fleet && m.mpg && m.mpg < fleet * 0.85 ? "var(--loss)" : undefined,
                  }))}
                />
              )}
            </div>
            <div className="panel">
              <div className="panel-head"><h2>Cards</h2>{has(d.u, "fleet.create", "fleet.edit") && <Link className="small" href="/admin/fuel-cards/new">+ Add card</Link>}</div>
              {d.cards.length === 0 ? <p className="muted small">No fuel cards yet. Add each card&apos;s last 4 and the truck it belongs to.</p> : (
                <table><tbody>{d.cards.map((c) => (
                  <tr key={c.id}><td className="mono"><Link href={`/admin/fuel-cards/${c.id}`}>{c.provider} ····{c.last4}</Link></td><td className="mono">{c.unit_no ?? <span className="neg">no truck</span>}</td>
                    <td className="muted small">{c.full_name ?? ""}</td><td><span className={`badge ${c.status === "active" ? "ok" : c.status === "lost" ? "high" : ""}`}>{c.status}</span></td></tr>))}</tbody></table>
              )}
            </div>
          </div>

          <div className="panel mt">
            <div className="panel-head">
              <h2>Fills</h2>
              <div className="row small">
                <Link href={href("/fuel", sp, { flagged: flaggedOnly ? null : "1" })}>{flaggedOnly ? "Show all" : "Flagged only"}</Link> · <Link href={href("/map", sp, { layer: "fuel" })}>See on map</Link>
              </div>
            </div>
            <FuelTable rows={fills} flaggedOnly={flaggedOnly} />
          </div>
        </>
      )}
    </>
  );
}
