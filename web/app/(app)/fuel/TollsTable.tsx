"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";

export type TollTxRow = {
  id: number;
  ts: string;
  has_time: boolean;
  provider: string;
  transponder: string;
  plate: string | null;
  agency: string | null;
  plaza: string;
  state: string | null;
  amount_cents: number;
  truck_id: number | null;
  unit_no: string | null;
};

const fmtDt = (iso: string, hasTime: boolean) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    ...(hasTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });

const fmtExact = (c: number) =>
  (c < 0 ? "−" : "") +
  Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function TollsTable({ rows }: { rows: TollTxRow[] }) {
  const columns = React.useMemo<ColumnDef<TollTxRow>[]>(
    () => [
      {
        accessorKey: "ts",
        header: "When",
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-zinc-400">
            {fmtDt(row.original.ts, row.original.has_time)}
          </span>
        ),
      },
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) =>
          row.original.truck_id ? (
            <Link href={`/trucks/${row.original.truck_id}`} className="font-mono font-semibold text-blue-400 hover:underline">
              {row.original.unit_no}
            </Link>
          ) : (
            <Badge variant="amber">unmatched</Badge>
          ),
      },
      {
        id: "transponder",
        header: "Provider / Tag",
        accessorFn: (r) => `${r.provider} ${r.transponder} ${r.plate ?? ""}`,
        cell: ({ row }) => (
          <div className="font-mono text-xs">
            <span className="text-zinc-200">{row.original.provider}</span>{" "}
            <span className="text-zinc-400">{row.original.transponder || row.original.plate || "—"}</span>
          </div>
        ),
      },
      {
        id: "plaza",
        header: "Agency / Plaza",
        accessorFn: (r) => `${r.agency ?? ""} ${r.plaza} ${r.state ?? ""}`,
        cell: ({ row }) => (
          <div>
            <span className="text-zinc-100">{row.original.plaza || row.original.agency || "—"}</span>
            {row.original.agency && row.original.plaza && (
              <span className="ml-1.5 text-xs text-zinc-500">{row.original.agency}</span>
            )}
          </div>
        ),
      },
      {
        accessorKey: "state",
        header: "State",
        cell: ({ row }) => <span className="font-mono text-xs text-zinc-300">{row.original.state ?? "—"}</span>,
      },
      {
        accessorKey: "amount_cents",
        header: "Amount",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono tabular-nums ${row.original.amount_cents < 0 ? "text-emerald-400" : "text-zinc-100"}`}>
            {fmtExact(row.original.amount_cents)}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <DataTable
      columns={columns}
      data={rows}
      searchPlaceholder="Filter truck, transponder, plaza, state…"
      emptyTitle="No toll transactions this month"
      emptySubtitle="Import PrePass, Bestpass, or E-ZPass statements to populate tolls."
    />
  );
}
