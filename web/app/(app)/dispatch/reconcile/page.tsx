import Link from "next/link";
import { db, has } from "@/lib/auth";
import { entitiesQ, entityCond } from "@/lib/queries";
import { readFilters, href } from "@/lib/filters";
import { date, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Dispatch Reconciliation" };

export default async function ReconcilePage(props: PageProps<"/dispatch/reconcile">) {
  const sp = await props.searchParams;
  const f = readFilters(sp);
  const tab = typeof sp.tab === "string" ? sp.tab : "unbilled";

  const d = await db(async (q, u) => ({
    u,
    entities: await entitiesQ(q),
    unbilled: await q<{
      id: number;
      ref: string;
      pu_date: string;
      del_date: string | null;
      customer_id: number | null;
      customer: string | null;
      entity: string;
      revenue_cents: number;
      pod_verified: boolean;
      pod_hold_pay: boolean;
      unit_no: string | null;
    }>(
      `select l.id, coalesce(l.load_number, l.trip_id) ref, l.pu_date::text, l.del_date::text,
              l.customer_id, c.name customer, e.short_name entity, l.revenue_cents, l.pod_verified, l.pod_hold_pay, t.unit_no
         from loads l
         join entities e on e.id = l.entity_id
         left join customers c on c.id = l.customer_id
         left join trucks t on t.id = l.truck_id
        where l.dispatch_status in ('delivered', 'completed')
          and l.revenue_cents > 0
          and ${entityCond("l.entity_id", 1)}
          and not exists (
            select 1 from invoice_lines il join invoices iv on iv.id = il.invoice_id
             where il.load_id = l.id and iv.status <> 'void'
          )
        order by coalesce(l.del_date, l.pu_date) asc, l.revenue_cents desc
        limit 250`,
      [f.entityId],
    ),
    mismatches: await q<{
      id: number;
      ref: string;
      pu_date: string;
      source: string;
      customer: string | null;
      revenue_cents: number;
      rate_con_cents: number | null;
      rate_verified: boolean;
      short_pay_reason: string | null;
    }>(
      `select l.id, coalesce(l.load_number, l.trip_id) ref, l.pu_date::text, l.source, c.name customer,
              l.revenue_cents, l.rate_con_cents, l.rate_verified, l.short_pay_reason
         from loads l
         left join customers c on c.id = l.customer_id
        where l.dispatch_status <> 'cancelled'
          and ${entityCond("l.entity_id", 1)}
          and ((l.rate_con_cents is not null and l.rate_con_cents <> l.revenue_cents) or not l.rate_verified)
        order by l.pu_date desc, l.id desc
        limit 250`,
      [f.entityId],
    ),
    unmatched: await q<{ id: number; trip_id: string; pu_date: string; dispatched_name: string | null; revenue_cents: number; unit_no: string | null }>(
      `select l.id, l.trip_id, l.pu_date::text, l.dispatched_name, l.revenue_cents, t.unit_no
         from q_unmatched_loads l left join trucks t on t.id = l.truck_id
        order by l.pu_date desc limit 200`,
    ),
  }), "dispatch.view", "finance.view");

  const unbilledTotal = d.unbilled.reduce((s, r) => s + Number(r.revenue_cents), 0);

  return (
    <>
      <PageHeader title="Dispatch & Billing Reconciliation" entities={d.entities} showMonth={false}>
        <Link className="btn" href="/dispatch">Dispatch board</Link>
        {has(d.u, "finance.create", "finance.edit") && (
          <Link className="btn primary" href="/finance/invoices/new">Draft invoice</Link>
        )}
      </PageHeader>
      <p className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
        Catches delivered loads not yet invoiced, short-paid rate confirmations, and unverified multi-load / unmatched imports.
      </p>

      <nav className="tabs">
        <Link href={href("/dispatch/reconcile", sp, { tab: "unbilled" })} className={tab === "unbilled" ? "on" : ""}>
          Delivered not invoiced ({d.unbilled.length} · {moneyExact(unbilledTotal)})
        </Link>
        <Link href={href("/dispatch/reconcile", sp, { tab: "rates" })} className={tab === "rates" ? "on" : ""}>
          Rate mismatches &amp; unverified ({d.mismatches.length})
        </Link>
        <Link href={href("/dispatch/reconcile", sp, { tab: "unmatched" })} className={tab === "unmatched" ? "on" : ""}>
          Missing truck / driver ({d.unmatched.length})
        </Link>
      </nav>

      {tab === "unbilled" && (
        <div className="panel">
          {d.unbilled.length === 0 ? (
            <div className="empty"><b>Every delivered load is invoiced</b>Nothing waiting to be billed.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Delivered</th>
                    <th>Load #</th>
                    <th>Customer</th>
                    <th>Company</th>
                    <th>Truck</th>
                    <th>POD</th>
                    <th className="num">Rate</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.unbilled.map((r) => (
                    <tr key={r.id}>
                      <td className="small font-mono">{date(r.del_date ?? r.pu_date)}</td>
                      <td className="font-mono"><Link href={`/dispatch/loads/${r.id}`}>{r.ref}</Link></td>
                      <td>{r.customer ?? <span className="neg">No customer linked</span>}</td>
                      <td className="small muted">{r.entity}</td>
                      <td className="font-mono small">{r.unit_no ?? "—"}</td>
                      <td>
                        {r.pod_verified ? (
                          <span className="badge ok">POD verified</span>
                        ) : (
                          <span className="badge warn">POD pending</span>
                        )}
                      </td>
                      <td className="num font-mono">{moneyExact(r.revenue_cents)}</td>
                      <td className="num">
                        {r.customer_id && has(d.u, "finance.create", "finance.edit") && (
                          <Link className="btn small" href={`/finance/invoices/new?customer=${r.customer_id}`}>Invoice →</Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "rates" && (
        <div className="panel">
          {d.mismatches.length === 0 ? (
            <div className="empty"><b>No rate discrepancies</b>All rate confirmations and imported trips match.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Pickup</th>
                    <th>Load #</th>
                    <th>Customer</th>
                    <th>Source</th>
                    <th className="num">Rate con</th>
                    <th className="num">Current rate</th>
                    <th className="num">Diff</th>
                    <th>Reason / Status</th>
                  </tr>
                </thead>
                <tbody>
                  {d.mismatches.map((r) => {
                    const diff = r.rate_con_cents != null ? r.revenue_cents - r.rate_con_cents : null;
                    return (
                      <tr key={r.id}>
                        <td className="small font-mono">{date(r.pu_date)}</td>
                        <td className="font-mono"><Link href={`/dispatch/loads/${r.id}`}>{r.ref}</Link></td>
                        <td>{r.customer ?? "—"}</td>
                        <td className="small muted">{r.source}</td>
                        <td className="num font-mono">{r.rate_con_cents != null ? moneyExact(r.rate_con_cents) : "—"}</td>
                        <td className="num font-mono">{moneyExact(r.revenue_cents)}</td>
                        <td className={`num font-mono ${diff != null && diff < 0 ? "neg" : ""}`}>
                          {diff != null ? moneyExact(diff) : "—"}
                        </td>
                        <td className="small">
                          {r.short_pay_reason ?? (!r.rate_verified ? <span className="badge high">rate unverified</span> : "—")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "unmatched" && (
        <div className="panel">
          {d.unmatched.length === 0 ? (
            <div className="empty"><b>Everything is matched</b>All loads have a truck and driver.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Pickup</th>
                    <th>Trip</th>
                    <th>Dispatched as</th>
                    <th>Truck</th>
                    <th className="num">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {d.unmatched.map((r) => (
                    <tr key={r.id}>
                      <td className="small font-mono">{date(r.pu_date)}</td>
                      <td className="font-mono"><Link href={`/dispatch/loads/${r.id}`}>{r.trip_id}</Link></td>
                      <td>{r.dispatched_name ?? "—"}</td>
                      <td className="font-mono">{r.unit_no ?? <span className="badge high">?</span>}</td>
                      <td className="num font-mono">{moneyExact(r.revenue_cents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
