import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { money, moneyExact, num, dateTime, monthLabel } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { BarList } from "@/components/charts";
import { resolveNow } from "./actions";

export const metadata = { title: "Fuel" };

export default async function Fuel(props: PageProps<"/fuel">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const flaggedOnly = sp.flagged === "1";
  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    mpg: await q<{ truck_id: number; unit_no: string; mpg: number | null; diesel_gallons: number | null; eld_miles: number | null; fuel_cents: number }>(
      `select truck_id, unit_no, mpg, diesel_gallons, eld_miles, fuel_cents from truck_month_pnl
        where month = $1 and ${entityCond("entity_id", 2)} and fuel_cents > 0 order by mpg nulls last`, [f.month, f.entityId]),
    fills: await q<{ id: number; ts: Date; unit_no: string | null; truck_id: number | null; merchant: string; city: string; state: string; product: string; gallons: number | null; amount_cents: number; card_last4: string; provider: string; tank: number | null; flags: string[] | null }>(
      `select f.id, f.ts, t.unit_no, t.id truck_id, f.merchant, f.city, f.state, f.product, f.gallons, f.amount_cents, f.card_last4, f.provider, t.tank_capacity_gal tank,
              (select array_agg(distinct a.rule_code) from alerts a where a.evidence->'fuel_tx_ids' @> to_jsonb(f.id)) flags
         from fuel_tx f left join trucks t on t.id = f.truck_id
        where f.ts >= $1::date and f.ts < ($2::date + 1) and ($3::bigint is null or t.entity_id = $3)
        order by f.ts desc limit 500`, [f.month, f.monthEnd, f.entityId]),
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
  const fills = flaggedOnly ? d.fills.filter((x) => x.flags?.length || (x.tank && Number(x.gallons) > x.tank * 1.05) || !x.truck_id) : d.fills;
  return (
    <>
      <PageHeader title={`Fuel · ${monthLabel(f.month)}`} entities={d.entities} />
      {sp.resolved && <div className="success" style={{ marginBottom: 12 }}>Matched {String(sp.resolved)} fills to trucks.</div>}

      {d.unassigned.length > 0 && (
        <div className="panel" style={{ borderColor: "var(--loss)", marginBottom: 14 }}>
          <div className="panel-head">
            <h2>Unassigned fuel <span className="badge high">{d.unassigned.reduce((s, u) => s + u.n, 0)} fills</span></h2>
            {has(d.u, "imports.create", "fleet.edit") && <form action={resolveNow}><button className="small">Match again</button></form>}
          </div>
          <p className="muted small" style={{ marginTop: -6 }}>These cards aren&apos;t linked to a truck for the dates used. Add the card, then “Match again”.</p>
          <table><tbody>{d.unassigned.map((u) => (
            <tr key={u.provider + u.card_last4}>
              <td>{u.provider} ····<b>{u.card_last4}</b></td><td className="muted small">{dateTime(u.first)} → {dateTime(u.last)}</td>
              <td className="num">{u.n} fills</td><td className="num neg">{money(Number(u.total))}</td>
              <td>{has(d.u, "fleet.create", "fleet.edit") && <Link className="small" href={`/admin/fuel-cards/new?provider=${u.provider}&last4=${u.card_last4}&start_date=${new Date(u.first).toISOString().slice(0, 10)}`}>Link card →</Link>}</td>
            </tr>))}</tbody></table>
        </div>
      )}

      <div className="grid g2">
        <div className="panel">
          <div className="panel-head"><h2>MPG by truck</h2><span className="muted small">fleet {fleet ? fleet.toFixed(2) : "—"} · ELD miles ÷ diesel gallons</span></div>
          {d.mpg.length === 0 ? <div className="empty"><b>No fuel this month</b>Import TCS and Mudflap exports.</div> : (
            <BarList
              format={(v) => (v ? v.toFixed(2) : "no ELD miles")}
              max={Math.max(8, ...withMpg.map((m) => Number(m.mpg)))}
              rows={d.mpg.map((m) => ({
                label: <Link href={href(`/trucks/${m.truck_id}`, sp, { tab: "fuel" })}>{m.unit_no} <span className="faint small">{num(m.diesel_gallons)} gal · {money(m.fuel_cents)}</span></Link>,
                value: Number(m.mpg ?? 0),
                color: fleet && m.mpg && m.mpg < fleet * 0.85 ? "var(--loss)" : undefined,
              }))}
            />
          )}
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Cards</h2>{has(d.u, "fleet.create", "fleet.edit") && <Link className="small" href="/admin/fuel-cards/new">+ Add card</Link>}</div>
          {d.cards.length === 0 ? <p className="muted">No fuel cards yet. Add each card&apos;s last 4 and the truck it belongs to.</p> : (
            <table><tbody>{d.cards.map((c) => (
              <tr key={c.id}><td><Link href={`/admin/fuel-cards/${c.id}`}>{c.provider} ····{c.last4}</Link></td><td>{c.unit_no ?? <span className="neg">no truck</span>}</td>
                <td className="muted small">{c.full_name ?? ""}</td><td><span className={`badge ${c.status === "active" ? "ok" : c.status === "lost" ? "high" : ""}`}>{c.status}</span></td></tr>))}</tbody></table>
          )}
        </div>
      </div>

      <div className="panel mt">
        <div className="panel-head">
          <h2>Fills</h2>
          <div className="row small"><Link href={href("/fuel", sp, { flagged: flaggedOnly ? null : "1" })}>{flaggedOnly ? "Show all" : "Flagged only"}</Link> · <Link href={href("/map", sp, { layer: "fuel" })}>See on map</Link></div>
        </div>
        {fills.length === 0 ? <p className="muted">No fills{flaggedOnly ? " flagged" : ""} this month.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>When</th><th>Truck</th><th>Card</th><th>Where</th><th>Product</th><th className="num">Gallons</th><th className="num">Amount</th><th>Flags</th></tr></thead>
            <tbody>{fills.map((x) => {
              const over = x.tank && x.gallons && Number(x.gallons) > x.tank * 1.05;
              return (
                <tr key={x.id}>
                  <td className="small">{dateTime(x.ts)}</td>
                  <td>{x.truck_id ? <Link href={`/trucks/${x.truck_id}`}>{x.unit_no}</Link> : <span className="neg">unassigned</span>}</td>
                  <td className="mono">{x.provider} {x.card_last4}</td><td>{x.merchant} <span className="muted small">{x.city}, {x.state}</span></td>
                  <td>{x.product === "diesel" ? "diesel" : <span className="badge med">{x.product}</span>}</td>
                  <td className="num">{num(x.gallons, 1)}</td><td className="num">{moneyExact(x.amount_cents)}</td>
                  <td>{over && <span className="badge high">over tank</span>}{x.flags?.map((r) => <span key={r} className="badge high" style={{ marginLeft: 4 }}>{r}</span>)}</td>
                </tr>);
            })}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
