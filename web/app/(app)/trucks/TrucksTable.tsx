"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";

export type TruckListRow = {
  id: number;
  unit_no: string;
  short_name: string;
  ownership: string;
  active: boolean;
  people: string | null;
  status: string | null;
  active_load_id: number | null;
  load_number: string | null;
  expiring: number;
  gross_cents: number | null;
  truck_net_cents: number | null;
  overhead_share_cents: number | null;
  miles: number | null;
  mpg: number | null;
  loaded_pct: number | null;
  trend: number[] | null;
  missing: string[];
};

const fmtUsd = (c: number, sign = false) => {
  const abs = Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  if (c < 0) return `−${abs}`;
  if (sign && c > 0) return `+${abs}`;
  return abs;
};

const fmtNum = (n: number | null) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));

const STATUS_META: Record<string, { label: string; variant: "emerald" | "sky" | "amber" | "rose" | "neutral" }> = {
  available: { label: "Available", variant: "emerald" },
  on_load: { label: "On a load", variant: "sky" },
  maintenance: { label: "In shop", variant: "amber" },
  out_of_service: { label: "Out of service", variant: "rose" },
  inactive: { label: "Inactive", variant: "neutral" },
};

function MiniSpark({ values }: { values: number[] }) {
  if (values.length < 2) return <span className="text-zinc-600">—</span>;
  const w = 88, h = 24;
  const max = Math.max(...values, 0), min = Math.min(...values, 0), span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - ((v - min) / span) * h}`).join(" ");
  const last = values[values.length - 1];
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={pts} fill="none" stroke={last >= 0 ? "#10B981" : "#F43F5E"} strokeWidth={1.75} />
    </svg>
  );
}

export function TrucksTable({ rows, qs }: { rows: TruckListRow[]; qs: string }) {
  const [selected, setSelected] = React.useState<TruckListRow | null>(null);

  const columns = React.useMemo<ColumnDef<TruckListRow>[]>(
    () => [
      {
        accessorKey: "unit_no",
        header: "Unit",
        cell: ({ row }) => (
          <span className="font-mono font-semibold text-zinc-100">{row.original.unit_no}</span>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => {
          const m = STATUS_META[row.original.status ?? "available"] ?? { label: row.original.status ?? "—", variant: "neutral" as const };
          return (
            <div className="flex items-center gap-1.5">
              <Badge variant={m.variant}>{m.label}</Badge>
              {row.original.load_number && row.original.active_load_id && (
                <Link
                  href={`/dispatch/loads/${row.original.active_load_id}`}
                  onClick={(e) => e.stopPropagation()}
                  className="font-mono text-[11px] text-blue-400 hover:underline"
                >
                  #{row.original.load_number}
                </Link>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "short_name",
        header: "Co.",
        cell: ({ row }) => <span className="text-zinc-400">{row.original.short_name}</span>,
      },
      {
        accessorKey: "ownership",
        header: "Type",
        cell: ({ row }) => (
          <span className="text-xs text-zinc-400">{row.original.ownership === "owner_op" ? "Owner-op" : "Company"}</span>
        ),
      },
      {
        accessorKey: "people",
        header: "Assigned",
        cell: ({ row }) => row.original.people ? <span className="text-zinc-200">{row.original.people}</span> : <span className="text-xs text-rose-400">nobody assigned</span>,
      },
      {
        accessorKey: "miles",
        header: "Miles",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{fmtNum(row.original.miles)}</span>,
      },
      {
        accessorKey: "gross_cents",
        header: "Revenue",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{fmtUsd(row.original.gross_cents ?? 0)}</span>,
      },
      {
        id: "net",
        header: "Net (after OH)",
        meta: { align: "right" },
        accessorFn: (t) => (t.truck_net_cents == null ? 0 : t.truck_net_cents - (t.overhead_share_cents ?? 0)),
        cell: ({ row }) => {
          const t = row.original;
          const net = t.truck_net_cents == null ? 0 : t.truck_net_cents - (t.overhead_share_cents ?? 0);
          return (
            <span className={`font-mono font-semibold tabular-nums ${net < 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {fmtUsd(net, true)}
            </span>
          );
        },
      },
      {
        accessorKey: "mpg",
        header: "MPG",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.mpg ?? "—"}</span>,
      },
      {
        id: "trend",
        header: "6-mo net",
        enableSorting: false,
        cell: ({ row }) => <MiniSpark values={row.original.trend ?? []} />,
      },
      {
        id: "setup",
        header: "Setup",
        accessorFn: (t) => `${t.expiring} ${t.missing.join(" ")}`,
        cell: ({ row }) => {
          const t = row.original;
          return (
            <div className="flex flex-wrap gap-1">
              {t.expiring > 0 && <Badge variant="amber">{t.expiring} expiring</Badge>}
              {t.missing.length ? (
                t.missing.map((m) => (
                  <Badge key={m} variant="amber">
                    {m}
                  </Badge>
                ))
              ) : (
                <Badge variant="emerald">complete</Badge>
              )}
            </div>
          );
        },
      },
    ],
    [],
  );

  const sel = selected ? rows.find((r) => r.id === selected.id) ?? null : null;
  const selNet = sel ? (sel.truck_net_cents == null ? 0 : sel.truck_net_cents - (sel.overhead_share_cents ?? 0)) : 0;

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        searchPlaceholder="Filter unit, driver, status…"
        onRowClick={(r) => setSelected(r)}
        emptyTitle="No trucks yet"
        emptySubtitle="Add your first truck in Admin → Trucks."
        toolbarExtra={<span>Click row for truck drawer</span>}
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
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Revenue</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {fmtUsd(sel.gross_cents ?? 0)}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Net Profit</div>
                    <div className={`mt-1 font-mono text-base font-semibold tabular-nums ${selNet < 0 ? "text-rose-400" : "text-emerald-400"}`}>
                      {fmtUsd(selNet, true)}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Loaded %</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {sel.loaded_pct != null ? `${sel.loaded_pct}%` : "—"}
                    </div>
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Assigned driver(s)</span>
                    <span className="text-zinc-200">{sel.people ?? "Unassigned"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Active load</span>
                    <span className="font-mono text-zinc-200">{sel.load_number ? `#${sel.load_number}` : "None"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Miles / MPG</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {fmtNum(sel.miles)} mi · {sel.mpg ?? "—"} mpg
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-zinc-400">Setup checks</span>
                    <span className="flex flex-wrap gap-1 justify-end">
                      {sel.missing.length ? sel.missing.map((m) => <Badge key={m} variant="amber">{m}</Badge>) : <Badge variant="emerald">complete</Badge>}
                    </span>
                  </div>
                </div>

                <Link
                  href={`/trucks/${sel.id}${qs}`}
                  className="block w-full text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                >
                  Open Truck P&amp;L, Loads, Fuel &amp; Documents
                </Link>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
