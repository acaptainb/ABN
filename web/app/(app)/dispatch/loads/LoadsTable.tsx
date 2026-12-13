"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { STATUS_LABEL, type LoadStatus } from "@/lib/dispatch";
import { ArrowUpRight } from "lucide-react";

export type LoadListRow = {
  id: number;
  load_number: string | null;
  trip_id: string | null;
  source: string;
  dispatch_status: LoadStatus;
  pu_date: string;
  del_date: string | null;
  origin_city: string | null;
  origin_state: string | null;
  dest_city: string | null;
  dest_state: string | null;
  customer: string | null;
  unit_no: string | null;
  driver: string | null;
  revenue_cents: number;
  docs: number;
};

const fmtExact = (c: number) =>
  (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function tone(s: LoadStatus): "emerald" | "amber" | "rose" | "sky" | "neutral" {
  if (s === "delivered" || s === "completed") return "emerald";
  if (s === "on_hold" || s === "cancelled") return "rose";
  if (s === "at_pickup" || s === "at_delivery") return "amber";
  if (s === "in_transit" || s === "picked_up" || s === "dispatched" || s === "assigned") return "sky";
  return "neutral";
}

export function LoadsTable({ rows }: { rows: LoadListRow[] }) {
  const [selected, setSelected] = React.useState<LoadListRow | null>(null);

  const columns = React.useMemo<ColumnDef<LoadListRow>[]>(
    () => [
      {
        id: "load",
        header: "Load",
        accessorFn: (r) => r.load_number ?? r.trip_id ?? String(r.id),
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <span className="font-mono font-semibold text-zinc-100">{row.original.load_number ?? row.original.trip_id}</span>
            {row.original.source !== "dispatch" && (
              <span className="text-[10.5px] text-zinc-500">{row.original.source}</span>
            )}
          </div>
        ),
      },
      {
        accessorKey: "dispatch_status",
        header: "Status",
        cell: ({ row }) => <Badge variant={tone(row.original.dispatch_status)}>{STATUS_LABEL[row.original.dispatch_status]}</Badge>,
      },
      {
        accessorKey: "pu_date",
        header: "Pickup",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.pu_date?.slice(0, 10)}</span>,
      },
      {
        id: "lane",
        header: "Route",
        accessorFn: (r) => `${r.origin_city ?? ""} ${r.origin_state ?? ""} ${r.dest_city ?? ""} ${r.dest_state ?? ""}`,
        cell: ({ row }) => {
          const r = row.original;
          return (
            <span className="text-zinc-200">
              {r.origin_city}
              {r.origin_state ? `, ${r.origin_state}` : ""} → {r.dest_city}
              {r.dest_state ? `, ${r.dest_state}` : ""}
            </span>
          );
        },
      },
      {
        accessorKey: "customer",
        header: "Customer",
        cell: ({ row }) => <span className="text-zinc-400">{row.original.customer ?? "—"}</span>,
      },
      {
        id: "unit_driver",
        header: "Truck / Driver",
        accessorFn: (r) => `${r.unit_no ?? ""} ${r.driver ?? ""}`,
        cell: ({ row }) => (
          <span className="font-mono text-xs text-zinc-300">
            {row.original.unit_no ?? <span className="text-rose-400">—</span>} ·{" "}
            <span className="font-sans text-zinc-400">{row.original.driver ?? "—"}</span>
          </span>
        ),
      },
      {
        accessorKey: "revenue_cents",
        header: "Rate",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-100">{fmtExact(row.original.revenue_cents)}</span>,
      },
      {
        accessorKey: "docs",
        header: "Docs",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{row.original.docs || "—"}</span>,
      },
    ],
    [],
  );

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        searchPlaceholder="Filter visible loads…"
        onRowClick={(r) => setSelected(r)}
        emptyTitle="No loads match"
        emptySubtitle="Create one from Dispatch, or adjust filters."
        toolbarExtra={<span>Click row for drawer</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent>
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div>
                    <SheetTitle className="font-mono">Load #{selected.load_number ?? selected.trip_id}</SheetTitle>
                    <SheetDescription>{selected.customer ?? "No customer"}</SheetDescription>
                  </div>
                  <Link
                    href={`/dispatch/loads/${selected.id}`}
                    className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Full load <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="flex items-center justify-between rounded-md border border-[#27272A] bg-[#111114] p-3">
                  <Badge variant={tone(selected.dispatch_status)}>{STATUS_LABEL[selected.dispatch_status]}</Badge>
                  <span className="font-mono text-base font-semibold tabular-nums text-zinc-100">
                    {fmtExact(selected.revenue_cents)}
                  </span>
                </div>
                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Lane</span>
                    <span className="font-medium text-zinc-100">
                      {selected.origin_city}, {selected.origin_state} → {selected.dest_city}, {selected.dest_state}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Pickup / Delivery</span>
                    <span className="font-mono tabular-nums text-zinc-300">
                      {selected.pu_date?.slice(0, 10)} → {selected.del_date?.slice(0, 10) ?? "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Truck / Driver</span>
                    <span className="font-mono text-zinc-200">
                      {selected.unit_no ?? "—"} · {selected.driver ?? "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Documents attached</span>
                    <span className="font-mono tabular-nums text-zinc-200">{selected.docs}</span>
                  </div>
                </div>
                <Link
                  href={`/dispatch/loads/${selected.id}`}
                  className="block w-full text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                >
                  Open Load Details &amp; Stops
                </Link>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
