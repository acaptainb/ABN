import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, money } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Morning brief" };

export default async function MorningBrief() {
  const d = await db(async (q, u) => {
    const canFinance = has(u, "finance.view");
    const canAlerts = has(u, "alerts.view");

    const [uninvoiced] = canFinance
      ? await q<{ n: number; c: number }>(
          `select count(*)::int n, coalesce(sum(l.revenue_cents),0)::bigint c from loads l
            where l.dispatch_status in ('delivered','completed') and l.customer_id is not null and l.source <> 'relay'
              and not exists (select 1 from invoice_lines il join invoices i on i.id = il.invoice_id where il.load_id = l.id and i.status <> 'void')`,
        )
      : [{ n: 0, c: 0 }];

    const alerts = !canAlerts
      ? []
      : await q<{ id: number; rule_code: string; severity: string; title: string; amount_cents: number | null; unit_no: string | null }>(
          `select a.id, a.rule_code, a.severity, a.title, a.amount_cents, t.unit_no
             from alerts a left join trucks t on t.id = a.truck_id
            where a.status = 'open' and a.severity = 'high'
            order by abs(coalesce(a.amount_cents,0)) desc, a.created_at desc limit 8`,
        );

    const [trucks] = await q<{ on_load: number; available: number; maintenance: number }>(
      `select (select count(*)::int from truck_status_now where status = 'on_load') on_load,
              (select count(*)::int from truck_status_now where status = 'available') available,
              (select count(*)::int from truck_status_now where status = 'maintenance') maintenance`,
    );

    const expiring = await q<{ kind: string; ref_id: number; label: string; item: string; expires_on: string; expired: boolean }>(
      "select kind, ref_id, label, item, expires_on, expires_on < current_date expired from expirations where expires_on <= current_date + 30 order by expires_on limit 8",
    );

    return { canFinance, canAlerts, uninvoiced, alerts, trucks, expiring };
  }, "dashboard.view");

  return (
    <>
      <PageHeader title="Morning brief" showFilters={false}>
        <Link className="btn" href="/">Overview</Link>
      </PageHeader>

      <section className="grid g2">
        <div className="panel">
          <div className="panel-head">
            <h2>Delivered loads not invoiced</h2>
            {d.canFinance && <Link className="small" href="/finance/ready">Ready to bill →</Link>}
          </div>
          {!d.canFinance ? (
            <p className="muted small">Requires finance permission.</p>
          ) : (
            <Link href="/finance/ready" className="kpi" style={{ display: "block", color: "var(--text)" }}>
              <div className="label">Ready to bill</div>
              <div className="value">{money(Number(d.uninvoiced.c))}</div>
              <div className="sub font-mono">
                {d.uninvoiced.n} delivered load{d.uninvoiced.n === 1 ? "" : "s"} not invoiced
              </div>
            </Link>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Trucks right now</h2>
            <Link className="small" href="/trucks">Fleet →</Link>
          </div>
          <div className="grid g3">
            <div className="kpi">
              <div className="label">On load</div>
              <div className="value">{d.trucks.on_load}</div>
            </div>
            <div className="kpi">
              <div className="label">Available</div>
              <div className="value pos">{d.trucks.available}</div>
            </div>
            <div className="kpi">
              <div className="label">Maintenance</div>
              <div className="value">{d.trucks.maintenance}</div>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Open high alerts</h2>
            <Link className="small" href="/alerts">All alerts →</Link>
          </div>
          {!d.canAlerts ? (
            <p className="muted small">Requires alerts permission.</p>
          ) : d.alerts.length === 0 ? (
            <p className="muted small">No open high alerts.</p>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {d.alerts.map((a) => (
                <Link key={a.id} href={`/alerts/${a.id}`} className="row" style={{ color: "var(--text)" }}>
                  <span className={`badge ${a.severity}`}>{a.rule_code}</span>
                  <span style={{ flex: 1 }} className="small">
                    {a.unit_no && <b className="font-mono">{a.unit_no} · </b>}
                    {a.title}
                  </span>
                  <span className="num small">{a.amount_cents ? money(Math.abs(a.amount_cents)) : ""}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Papers expiring within 30 days</h2>
            <Link className="small" href="/documents?view=expiring">All →</Link>
          </div>
          {d.expiring.length === 0 ? (
            <p className="muted small">Nothing expires in the next 30 days.</p>
          ) : (
            <table>
              <tbody>
                {d.expiring.map((x, i) => (
                  <tr key={i}>
                    <td>
                      <Link
                        href={
                          x.kind === "truck"
                            ? `/trucks/${x.ref_id}?tab=profile`
                            : x.kind === "trailer"
                              ? `/admin/trailers/${x.ref_id}`
                              : x.kind === "person"
                                ? `/people/${x.ref_id}`
                                : `/api/documents/${x.ref_id}`
                        }
                      >
                        {x.label}
                      </Link>{" "}
                      <span className="faint small">{x.item}</span>
                    </td>
                    <td className={`num small ${x.expired ? "neg" : ""}`}>
                      {x.expired ? "expired " : ""}
                      {date(x.expires_on)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </>
  );
}
