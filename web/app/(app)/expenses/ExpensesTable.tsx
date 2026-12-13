"use client";

import * as React from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";

export type ExpenseTxRow = {
  id: number;
  posted_date: string;
  description: string;
  payee: string | null;
  amount_cents: number;
  account_name: string;
  category: string | null;
  unit_no: string | null;
  short_name: string | null;
  is_personal: boolean;
  categorized_by: string | null;
};

const fmtExact = (c: number) =>
  (c < 0 ? "−" : "") +
  Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function ExpensesTable({ rows }: { rows: ExpenseTxRow[] }) {
  const columns = React.useMemo<ColumnDef<ExpenseTxRow>[]>(
    () => [
      {
        accessorKey: "posted_date",
        header: "Date",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.posted_date?.slice(0, 10)}</span>,
      },
      {
        accessorKey: "description",
        header: "Description",
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <span className="text-zinc-100">{row.original.description}</span>
            {row.original.is_personal && <Badge variant="amber">personal</Badge>}
          </div>
        ),
      },
      {
        accessorKey: "account_name",
        header: "Account",
        cell: ({ row }) => <span className="text-xs text-zinc-400">{row.original.account_name}</span>,
      },
      {
        accessorKey: "category",
        header: "Category",
        cell: ({ row }) =>
          row.original.category ? (
            <span className="text-zinc-200">
              {row.original.category}{" "}
              {row.original.categorized_by === "rule" && <span className="text-[11px] text-zinc-500">(rule)</span>}
            </span>
          ) : (
            <Badge variant="rose">uncategorized</Badge>
          ),
      },
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) => <span className="font-mono text-xs text-zinc-300">{row.original.unit_no ?? "—"}</span>,
      },
      {
        accessorKey: "short_name",
        header: "Co.",
        cell: ({ row }) => <span className="text-xs text-zinc-400">{row.original.short_name ?? "—"}</span>,
      },
      {
        accessorKey: "amount_cents",
        header: "Amount",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono tabular-nums ${row.original.amount_cents >= 0 ? "text-emerald-400" : "text-zinc-100"}`}>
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
      searchPlaceholder="Filter transactions…"
      emptyTitle="No bank or card transactions this month"
      emptySubtitle="Import statements on the Imports page."
    />
  );
}
