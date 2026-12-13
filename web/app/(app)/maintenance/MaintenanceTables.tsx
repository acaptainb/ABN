"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";

export type MaintHistoryRow = {
  id: number;
  unit_no: string;
  title: string;
  kind: string;
  opened_on: string;
  closed_on: string | null;
  shop: string | null;
  cost_cents: number;
  odometer: number | null;
};

export type MaintCostRow = {
  unit_no: string;
  truck_id: number;
  cost_cents: number;
  jobs: number;
  down_days: number;
};

const fmtExact = (c: number) =>
  (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtNum = (n: number | null) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));

export function MaintHistoryTable({ rows, labels }: { rows: MaintHistoryRow[]; labels: Record<string, string> }) {
  const columns = React.useMemo<ColumnDef<MaintHistoryRow>[]>(
    () => [
      {
        accessorKey: "closed_on",
        header: "Done",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.closed_on?.slice(0, 10) ?? "—"}</span>,
      },
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) => <span className="font-mono font-semibold text-zinc-100">{row.original.unit_no}</span>,
      },
      {
        accessorKey: "title",
        header: "Work",
        cell: ({ row }) => (
          <div>
            <div className="text-zinc-100">{row.original.title}</div>
            <div className="text-[11px] text-zinc-500">{labels[row.original.kind] ?? row.original.kind}</div>
          </div>
        ),
      },
      {
        accessorKey: "shop",
        header: "Shop",
        cell: ({ row }) => <span className="text-xs text-zinc-400">{row.original.shop ?? "—"}</span>,
      },
      {
        accessorKey: "odometer",
        header: "Odometer",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{fmtNum(row.original.odometer)}</span>,
      },
      {
        accessorKey: "cost_cents",
        header: "Cost",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-100">{fmtExact(row.original.cost_cents)}</span>,
      },
    ],
    [labels],
  );

  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter history by unit, shop, work…" maxHeightClass="max-h-[380px]" />;
}

export function MaintCostTable({ rows }: { rows: MaintCostRow[] }) {
  const columns = React.useMemo<ColumnDef<MaintCostRow>[]>(
    () => [
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) => (
          <Link href={`/maintenance?truck=${row.original.truck_id}`} className="font-mono font-semibold text-blue-400 hover:underline">
            {row.original.unit_no}
          </Link>
        ),
      },
      {
        accessorKey: "jobs",
        header: "Jobs",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.jobs}</span>,
      },
      {
        accessorKey: "down_days",
        header: "Down days",
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.down_days > 0 ? (
            <Badge variant={row.original.down_days >= 7 ? "rose" : "amber"}>{row.original.down_days}d</Badge>
          ) : (
            <span className="font-mono text-zinc-500">0</span>
          ),
      },
      {
        accessorKey: "cost_cents",
        header: "12-mo Cost",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono font-semibold tabular-nums text-zinc-100">{fmtExact(row.original.cost_cents)}</span>,
      },
    ],
    [],
  );

  return <DataTable columns={columns} data={rows} maxHeightClass="max-h-[380px]" />;
}
