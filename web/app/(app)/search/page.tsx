import Link from "next/link";
import { db, has } from "@/lib/auth";
import { moneyExact, date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Search" };

export default async function Search(props: PageProps<"/search">) {
  const sp = await props.searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const like = `%${q}%`;
  const d = q.length < 2 ? null : await db(async (qq, u) => ({
    trucks: has(u, "fleet.view", "dispatch.view") ? await qq<{ id: number; unit_no: string; vin: string | null; plate: string | null }>(
      "select id, unit_no, vin, plate from trucks where unit_no ilike $1 or vin ilike $1 or plate ilike $1 order by unit_no limit 10", [like]) : [],
    people: has(u, "drivers.view") ? await qq<{ id: number; full_name: string; role: string }>(
      "select id, full_name, role from people where full_name ilike $1 or array_to_string(aliases, ' ') ilike $1 or phone ilike $1 order by full_name limit 10", [like]) : [],
    loads: has(u, "dispatch.view", "finance.view") ? await qq<{ id: number; trip_id: string; pu_date: string; revenue_cents: number; truck_id: number | null }>(
      "select id, trip_id, pu_date, revenue_cents, truck_id from loads where trip_id ilike $1 or load_id ilike $1 or invoice_ref ilike $1 order by pu_date desc limit 10", [like]) : [],
    cards: has(u, "fleet.view") ? await qq<{ id: number; provider: string; last4: string; truck_id: number | null }>(
      "select id, provider, last4, truck_id from fuel_cards where last4 ilike $1 or label ilike $1 limit 10", [like]) : [],
    bank: has(u, "finance.view") ? await qq<{ id: number; posted_date: string; description: string; amount_cents: number }>(
      "select id, posted_date, description, amount_cents from bank_tx where description ilike $1 or payee ilike $1 order by posted_date desc limit 10", [like]) : [],
  }));
  const total = d ? Object.values(d).reduce((s, a) => s + a.length, 0) : 0;
  return (
    <>
      <PageHeader title={q ? `Search: ${q}` : "Search"} showFilters={false} />
      {!d ? <div className="panel empty"><b>Type at least 2 characters</b>Search trucks, drivers, loads, fuel cards and bank payees.</div> : total === 0 ? (
        <div className="panel empty"><b>Nothing found for “{q}”</b>Try a unit number, a name, a trip ID or a card&apos;s last 4.</div>
      ) : (
        <div className="grid g2">
          {d.trucks.length > 0 && <div className="panel"><h3>Trucks</h3><table className="mt"><tbody>{d.trucks.map((t) => <tr key={t.id}><td><Link href={`/trucks/${t.id}`}>{t.unit_no}</Link></td><td className="muted small">{t.vin ?? ""} {t.plate ?? ""}</td></tr>)}</tbody></table></div>}
          {d.people.length > 0 && <div className="panel"><h3>People</h3><table className="mt"><tbody>{d.people.map((p) => <tr key={p.id}><td><Link href={`/people/${p.id}`}>{p.full_name}</Link></td><td className="muted small">{p.role === "owner" ? "Owner-operator" : "Driver"}</td></tr>)}</tbody></table></div>}
          {d.loads.length > 0 && <div className="panel"><h3>Loads</h3><table className="mt"><tbody>{d.loads.map((l) => <tr key={l.id}><td className="mono"><Link href={`/dispatch/loads/${l.id}`}>{l.trip_id}</Link></td><td className="small">{date(l.pu_date)}</td><td className="num">{moneyExact(l.revenue_cents)}</td></tr>)}</tbody></table></div>}
          {d.cards.length > 0 && <div className="panel"><h3>Fuel cards</h3><table className="mt"><tbody>{d.cards.map((c) => <tr key={c.id}><td><Link href={`/admin/fuel-cards/${c.id}`}>{c.provider} ····{c.last4}</Link></td></tr>)}</tbody></table></div>}
          {d.bank.length > 0 && <div className="panel"><h3>Bank & card transactions</h3><table className="mt"><tbody>{d.bank.map((b) => <tr key={b.id}><td className="small">{date(b.posted_date)}</td><td>{b.description}</td><td className="num">{moneyExact(b.amount_cents)}</td></tr>)}</tbody></table></div>}
        </div>
      )}
    </>
  );
}
