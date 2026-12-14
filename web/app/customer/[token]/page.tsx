import type { Metadata } from "next";
import Link from "next/link";
import { anon } from "@/lib/db";
import { date, mcNumber, moneyExact } from "@/lib/format";
import { STATUS_LABEL, type LoadStatus } from "@/lib/dispatch";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Customer Shipment & Invoice Portal",
  robots: { index: false, follow: false },
};

type PortalLoad = {
  load_number: string;
  reference_numbers: string | null;
  dispatch_status: LoadStatus;
  pu_date: string | null;
  del_date: string | null;
  origin_city: string | null;
  origin_state: string | null;
  dest_city: string | null;
  dest_state: string | null;
  equipment: string | null;
  pod_verified: boolean;
  carrier: string;
  track_token: string | null;
};

type PortalInvoice = {
  invoice_number: string;
  issue_date: string;
  due_date: string;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
  display_status: string;
  entity: string;
  pay_to: string | null;
};

type CustomerPortalData = {
  org: { name: string };
  customer: { name: string; mc: string | null };
  expires_at: string;
  loads: PortalLoad[];
  invoices: PortalInvoice[];
};

export default async function CustomerPortalPage(props: PageProps<"/customer/[token]">) {
  const { token } = await props.params;
  const [row] = await anon<{ data: CustomerPortalData | null }>(
    "select app.customer_portal($1) data",
    [token],
  );                        // the database is down: an error page, not "your link expired"
  const d = row?.data;

  if (!d) {
    return (
      <main className="min-h-screen bg-[#09090B] text-zinc-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-lg border border-[#27272A] bg-[#111114] p-6 text-center space-y-2">
          <h1 className="text-base font-semibold text-zinc-100">Portal link expired or revoked</h1>
          <p className="text-xs text-zinc-400">
            This customer portal link is no longer valid. Ask dispatch or billing for a fresh link.
          </p>
        </div>
      </main>
    );
  }

  const openBalance = d.invoices.reduce((acc, inv) => acc + Number(inv.balance_cents || 0), 0);
  const activeLoads = d.loads.filter((l) => !["delivered", "completed", "cancelled"].includes(l.dispatch_status)).length;
  const openInvoices = d.invoices.filter((i) => Number(i.balance_cents || 0) > 0).length;

  return (
    <main className="min-h-screen bg-[#09090B] text-zinc-100 px-4 py-8">
      <div className="max-w-5xl mx-auto space-y-5">
        <header className="rounded-lg border border-[#27272A] bg-[#111114] p-5 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">{d.org.name} · Customer Portal</div>
            <h1 className="text-2xl font-semibold text-zinc-100 mt-1">{d.customer.name}</h1>
            <p className="text-xs text-zinc-400 mt-1">
              {mcNumber(d.customer.mc) ?? "Loads and invoices"}
            </p>
          </div>
          <div className="flex gap-4 text-right font-mono">
            <div className="rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2">
              <div className="text-[10px] uppercase text-zinc-500">Active loads</div>
              <div className="text-lg font-semibold text-zinc-100">{activeLoads}</div>
            </div>
            <div className="rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2">
              <div className="text-[10px] uppercase text-zinc-500">Open balance ({openInvoices})</div>
              <div className={`text-lg font-semibold ${openBalance > 0 ? "text-amber-400" : "text-emerald-400"}`}>
                {moneyExact(openBalance)}
              </div>
            </div>
          </div>
        </header>

        <section className="rounded-lg border border-[#27272A] bg-[#111114] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">Shipments ({d.loads.length})</h2>
            <span className="text-[11px] text-zinc-500">Recent loads and live tracking</span>
          </div>
          {d.loads.length === 0 ? (
            <p className="text-xs text-zinc-400">No shipments on record yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[#27272A] text-left text-zinc-400">
                    <th className="py-2 pr-3">Load #</th>
                    <th className="py-2 pr-3">Lane</th>
                    <th className="py-2 pr-3">Dates</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">POD</th>
                    <th className="py-2 text-right">Tracking</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#27272A]/60">
                  {d.loads.map((l, idx) => (
                    <tr key={`${l.load_number}-${idx}`}>
                      <td className="py-2.5 pr-3">
                        <div className="font-mono font-semibold text-zinc-100">#{l.load_number}</div>
                        {l.reference_numbers && <div className="text-[11px] text-zinc-500">{l.reference_numbers}</div>}
                      </td>
                      <td className="py-2.5 pr-3 text-zinc-200">
                        {l.origin_city ?? "—"}, {l.origin_state ?? ""} → {l.dest_city ?? "—"}, {l.dest_state ?? ""}
                        <div className="text-[11px] text-zinc-500">{l.carrier}{l.equipment ? ` · ${l.equipment}` : ""}</div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-zinc-400">
                        {l.pu_date ? date(l.pu_date) : "—"} → {l.del_date ? date(l.del_date) : "—"}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="rounded border border-[#27272A] bg-[#09090B] px-2 py-0.5 text-[11px] text-zinc-200">
                          {STATUS_LABEL[l.dispatch_status] ?? l.dispatch_status.replace(/_/g, " ")}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3">
                        {l.pod_verified ? (
                          <span className="text-emerald-400">Verified</span>
                        ) : l.dispatch_status === "delivered" || l.dispatch_status === "completed" ? (
                          <span className="text-zinc-400">Pending</span>
                        ) : (
                          <span className="text-zinc-600">—</span>
                        )}
                      </td>
                      <td className="py-2.5 text-right">
                        {l.track_token ? (
                          <Link
                            href={`/track/${l.track_token}`}
                            className="inline-block rounded bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-500"
                          >
                            Live map →
                          </Link>
                        ) : (
                          <span className="text-zinc-600">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[#27272A] bg-[#111114] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">Invoices ({d.invoices.length})</h2>
            <span className="text-[11px] text-zinc-500">Sent &amp; settled invoices</span>
          </div>
          {d.invoices.length === 0 ? (
            <p className="text-xs text-zinc-400">No invoices posted yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[#27272A] text-left text-zinc-400">
                    <th className="py-2 pr-3">Invoice</th>
                    <th className="py-2 pr-3">Carrier</th>
                    <th className="py-2 pr-3">Issued / Due</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 text-right">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#27272A]/60">
                  {d.invoices.map((inv) => (
                    <tr key={inv.invoice_number}>
                      <td className="py-2.5 pr-3"><span className="font-mono font-semibold text-zinc-100">{inv.invoice_number}</span>{inv.pay_to && Number(inv.balance_cents) > 0 && <div className="mt-1 text-[11px] text-amber-400">Please pay: {inv.pay_to}</div>}</td>
                      <td className="py-2.5 pr-3 text-zinc-400">{inv.entity}</td>
                      <td className="py-2.5 pr-3 font-mono text-zinc-400">{date(inv.issue_date)} · due {date(inv.due_date)}</td>
                      <td className="py-2.5 pr-3">
                        <span className={`rounded px-2 py-0.5 text-[11px] ${
                          inv.display_status === "paid"
                            ? "bg-emerald-500/10 text-emerald-400"
                            : inv.display_status === "overdue"
                              ? "bg-rose-500/10 text-rose-400"
                              : "bg-zinc-800 text-zinc-300"
                        }`}>
                          {inv.display_status}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-zinc-300">{moneyExact(Number(inv.total_cents))}</td>
                      <td className={`py-2.5 text-right font-mono tabular-nums font-semibold ${Number(inv.balance_cents) > 0 ? "text-amber-400" : "text-emerald-400"}`}>
                        {moneyExact(Number(inv.balance_cents))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <footer className="text-center text-[11px] text-zinc-500">
          Read-only customer portal · link valid until {date(d.expires_at)}
        </footer>
      </div>
    </main>
  );
}
