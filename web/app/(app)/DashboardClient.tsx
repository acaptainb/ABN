"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";

export type DashboardTruckRow = {
  id: number;
  unit_no: string;
  short_name: string;
  ownership: string;
  setup: string | null;
  miles: number | null;
  gross_cents: number | null;
  truck_net_cents: number | null;
  overhead_share_cents: number | null;
  mpg: number | null;
  loaded_pct: number | null;
  company_costs_cents: number | null;
  open_alerts: number;
  owner_pay_cents: number | null;
  driver_pay_cents: number | null;
  fuel_cents: number | null;
  truck_payment_cents: number | null;
  insurance_cents: number | null;
  repairs_cents: number | null;
  trailer_cents: number | null;
  other_cents: number | null;
  recovered_cents: number | null;
};

const fmtUsd = (c: number | null | undefined, sign = false) => {
  if (c == null) return "—";
  const abs = Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  if (c < 0) return `−${abs}`;
  if (sign && c > 0) return `+${abs}`;
  return abs;
};

const fmtExact = (c: number | null | undefined) => {
  if (c == null) return "—";
  const abs = Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return c < 0 ? `−${abs}` : abs;
};

const fmtNum = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));

export function DashboardTruckTable({
  trucks,
  fleetMpg,
  qs,
  initialSelectedId,
}: {
  trucks: DashboardTruckRow[];
  fleetMpg: number | null;
  qs: string;
  initialSelectedId: number | null;
}) {
  const [selected, setSelected] = React.useState<DashboardTruckRow | null>(
    () => trucks.find((t) => t.id === initialSelectedId) ?? null,
  );

  const columns = React.useMemo<ColumnDef<DashboardTruckRow>[]>(
    () => [
      {
        accessorKey: "unit_no",
        header: "Unit",
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <span className="font-mono font-semibold text-zinc-100">{row.original.unit_no}</span>
            <span className="text-[11px] text-zinc-500">{row.original.short_name}</span>
          </div>
        ),
      },
      {
        id: "setup",
        header: "Setup",
        accessorFn: (r) => `${r.ownership} ${r.setup ?? ""}`,
        cell: ({ row }) => {
          const r = row.original;
          return (
            <span className="text-xs text-zinc-400">
              {r.ownership === "owner_op" ? "Owner" : "Co."} ·{" "}
              {r.setup?.includes("team") ? "team" : r.setup ? "solo" : <span className="text-rose-400">no driver</span>}
            </span>
          );
        },
      },
      {
        accessorKey: "miles",
        header: "Miles",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-300">{fmtNum(row.original.miles)}</span>,
      },
      {
        accessorKey: "gross_cents",
        header: "Revenue",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-200">{fmtUsd(row.original.gross_cents ?? 0)}</span>,
      },
      {
        id: "profit",
        header: "Net Profit",
        meta: { align: "right" },
        accessorFn: (r) => (r.truck_net_cents == null ? 0 : r.truck_net_cents - (r.overhead_share_cents ?? 0)),
        cell: ({ row }) => {
          const r = row.original;
          const profit = r.truck_net_cents == null ? null : r.truck_net_cents - (r.overhead_share_cents ?? 0);
          return (
            <span
              className={`font-mono font-semibold tabular-nums ${
                profit == null ? "text-zinc-500" : profit < 0 ? "text-rose-400" : "text-emerald-400"
              }`}
            >
              {profit == null ? "$0" : fmtUsd(profit, true)}
            </span>
          );
        },
      },
      {
        id: "per_mile",
        header: "$/mi",
        meta: { align: "right" },
        accessorFn: (r) => {
          const profit = r.truck_net_cents == null ? null : r.truck_net_cents - (r.overhead_share_cents ?? 0);
          return profit != null && r.miles ? profit / r.miles : null;
        },
        cell: ({ row }) => {
          const r = row.original;
          const profit = r.truck_net_cents == null ? null : r.truck_net_cents - (r.overhead_share_cents ?? 0);
          return (
            <span className="font-mono tabular-nums text-zinc-400">
              {profit != null && r.miles ? fmtExact(profit / r.miles) : "—"}
            </span>
          );
        },
      },
      {
        accessorKey: "mpg",
        header: "MPG",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span
            className={`font-mono tabular-nums ${
              row.original.mpg && fleetMpg && row.original.mpg < fleetMpg * 0.85 ? "text-amber-400" : "text-zinc-300"
            }`}
          >
            {row.original.mpg != null ? Number(row.original.mpg).toFixed(2) : "—"}
          </span>
        ),
      },
      {
        accessorKey: "open_alerts",
        header: "Alerts",
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.open_alerts ? <Badge variant="rose">{row.original.open_alerts}</Badge> : <span className="text-zinc-600">—</span>,
      },
    ],
    [fleetMpg],
  );

  const sel = selected ? trucks.find((t) => t.id === selected.id) ?? null : null;
  const selProfit = sel ? (sel.truck_net_cents ?? 0) - (sel.overhead_share_cents ?? 0) : 0;
  const selRev = sel?.gross_cents ?? 0;
  const selCostPerMile =
    sel && sel.miles ? ((sel.company_costs_cents ?? 0) + (sel.owner_pay_cents ?? 0) + (sel.driver_pay_cents ?? 0)) / sel.miles : null;

  const lines: [string, number | null, number][] = sel
    ? [
        ["Gross revenue", sel.gross_cents, 1],
        ["Owner pay", sel.owner_pay_cents, -1],
        ["Driver pay", sel.driver_pay_cents, -1],
        ["Fuel", sel.fuel_cents, -1],
        ["Truck payment", sel.truck_payment_cents, -1],
        ["Insurance", sel.insurance_cents, -1],
        ["Repairs", sel.repairs_cents, -1],
        ["Trailer", sel.trailer_cents, -1],
        ["Tolls, ELD, other", sel.other_cents, -1],
        ["Owner deductions recovered", sel.recovered_cents, 1],
        ["Overhead share", sel.overhead_share_cents, -1],
      ]
    : [];

  return (
    <>
      <DataTable
        columns={columns}
        data={trucks}
        searchPlaceholder="Filter unit, company, setup…"
        onRowClick={(r) => setSelected(r)}
        rowClassName={(r) => (sel?.id === r.id ? "bg-blue-500/10" : undefined)}
        emptyTitle="No trucks yet"
        emptySubtitle="Add trucks in Admin → Trucks, then import loads."
        toolbarExtra={<span className="text-zinc-500">Click row for P&amp;L drawer</span>}
      />

      <Sheet open={Boolean(sel)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent>
          {sel && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div>
                    <SheetTitle className="font-mono">Truck {sel.unit_no}</SheetTitle>
                    <SheetDescription>
                      {sel.short_name} · {sel.ownership === "owner_op" ? "Owner-Operator" : "Company Truck"}
                    </SheetDescription>
                  </div>
                  <Link
                    href={`/trucks/${sel.id}${qs}`}
                    className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Full profile <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Gross</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">{fmtUsd(selRev)}</div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Net Profit</div>
                    <div
                      className={`mt-1 font-mono text-base font-semibold tabular-nums ${
                        selProfit < 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {fmtUsd(selProfit, true)}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">MPG</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {sel.mpg != null ? Number(sel.mpg).toFixed(2) : "—"}
                    </div>
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] overflow-hidden">
                  <div className="border-b border-[#27272A] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Monthly P&amp;L Breakdown
                  </div>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-[#27272A]/70">
                      {lines
                        .filter(([, v], i) => i === 0 || (v ?? 0) !== 0)
                        .map(([label, v, s]) => (
                          <tr key={label}>
                            <td className="px-3 py-2 text-zinc-400">{label}</td>
                            <td className={`px-3 py-2 text-right font-mono tabular-nums ${s < 0 ? "text-rose-400" : "text-zinc-200"}`}>
                              {s < 0 ? "−" : ""}
                              {fmtExact(Math.abs(v ?? 0))}
                            </td>
                          </tr>
                        ))}
                      <tr className="bg-[#18181B]">
                        <td className="px-3 py-2 font-semibold text-zinc-100">Net Profit</td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-semibold tabular-nums ${
                            selProfit < 0 ? "text-rose-400" : "text-emerald-400"
                          }`}
                        >
                          {fmtUsd(selProfit, true)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 text-xs space-y-2">
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Revenue / mile</span>
                    <span className="font-mono tabular-nums text-zinc-200">{sel.miles ? fmtExact(selRev / sel.miles) : "—"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Cost / mile</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {selCostPerMile != null ? fmtExact(selCostPerMile) : "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Loaded ratio</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {sel.loaded_pct != null ? `${Number(sel.loaded_pct).toFixed(1)}%` : "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Open alerts</span>
                    <span className="font-mono tabular-nums text-zinc-200">{sel.open_alerts}</span>
                  </div>
                </div>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
