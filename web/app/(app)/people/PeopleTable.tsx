"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";

export type PersonRow = {
  id: number;
  full_name: string;
  role: string;
  short_name: string;
  active: boolean;
  unit_no: string | null;
  truck_id: number | null;
  seat: string | null;
  pct: number | null;
  pay_cents: number | null;
  deductions_cents: number | null;
  owed_cents: number | null;
  balance_cents: number | null;
};

const fmtUsd = (c: number | null) =>
  c == null
    ? "—"
    : (c < 0 ? "−" : "") +
      Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function PeopleTable({ rows, pay, qs }: { rows: PersonRow[]; pay: boolean; qs: string }) {
  const [selected, setSelected] = React.useState<PersonRow | null>(null);

  const columns = React.useMemo<ColumnDef<PersonRow>[]>(() => {
    const cols: ColumnDef<PersonRow>[] = [
      {
        accessorKey: "full_name",
        header: "Name",
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <span className="font-medium text-zinc-100">{row.original.full_name}</span>
            {!row.original.active && <Badge variant="neutral">inactive</Badge>}
          </div>
        ),
      },
      {
        accessorKey: "role",
        header: "Role",
        cell: ({ row }) => (
          <Badge variant={row.original.role === "owner" ? "sky" : "neutral"}>
            {row.original.role === "owner" ? "Owner-op" : "Driver"}
          </Badge>
        ),
      },
      {
        accessorKey: "short_name",
        header: "Co.",
        cell: ({ row }) => <span className="text-zinc-400">{row.original.short_name}</span>,
      },
      {
        id: "truck",
        header: "Truck",
        accessorFn: (p) => p.unit_no ?? "",
        cell: ({ row }) => {
          const p = row.original;
          return p.unit_no ? (
            <span className="font-mono text-xs text-zinc-200">
              <Link
                href={`/trucks/${p.truck_id}`}
                onClick={(e) => e.stopPropagation()}
                className="text-blue-400 hover:underline"
              >
                {p.unit_no}
              </Link>{" "}
              <span className="text-zinc-500">{p.seat}</span>
            </span>
          ) : (
            <span className="text-zinc-600">—</span>
          );
        },
      },
      {
        accessorKey: "pct",
        header: "Tier",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-zinc-300">{row.original.pct != null ? `${row.original.pct}%` : "—"}</span>
        ),
      },
    ];
    if (pay) {
      cols.push(
        {
          accessorKey: "pay_cents",
          header: "Pay (settled)",
          meta: { align: "right" },
          cell: ({ row }) => <span className="font-mono tabular-nums">{fmtUsd(row.original.pay_cents)}</span>,
        },
        {
          accessorKey: "deductions_cents",
          header: "Deductions",
          meta: { align: "right" },
          cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{fmtUsd(row.original.deductions_cents)}</span>,
        },
        {
          accessorKey: "owed_cents",
          header: "Owner owed",
          meta: { align: "right" },
          cell: ({ row }) =>
            row.original.role === "owner" ? (
              <span className="font-mono tabular-nums text-zinc-300">{fmtUsd(row.original.owed_cents ?? 0)}</span>
            ) : (
              <span className="text-zinc-600">—</span>
            ),
        },
        {
          accessorKey: "balance_cents",
          header: "Ledger",
          meta: { align: "right" },
          cell: ({ row }) => {
            const b = row.original.balance_cents ?? 0;
            return b ? (
              <span className={`font-mono tabular-nums ${b > 0 ? "text-rose-400" : "text-emerald-400"}`}>{fmtUsd(b)}</span>
            ) : (
              <span className="text-zinc-600">—</span>
            );
          },
        },
      );
    }
    return cols;
  }, [pay]);

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        searchPlaceholder="Filter name, role, unit…"
        onRowClick={(r) => setSelected(r)}
        rowClassName={(r) => (r.active ? undefined : "opacity-55")}
        emptyTitle="No drivers or owners yet"
        emptySubtitle="Add a person with every alias they appear under on load sheets."
        toolbarExtra={<span>Click row for person drawer</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent>
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div>
                    <SheetTitle>{selected.full_name}</SheetTitle>
                    <SheetDescription>
                      {selected.short_name} · {selected.role === "owner" ? "Owner-Operator" : "Driver"}
                    </SheetDescription>
                  </div>
                  <Link
                    href={`/people/${selected.id}${qs}`}
                    className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Full profile <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Assigned Truck</span>
                    <span className="font-mono text-zinc-200">
                      {selected.unit_no ?? "Unassigned"} {selected.seat ? `(${selected.seat})` : ""}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Pay Tier</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {selected.pct != null ? `${selected.pct}%` : "—"}
                    </span>
                  </div>
                  {pay && (
                    <>
                      <div className="flex justify-between">
                        <span className="text-zinc-400">Settled Pay (mo.)</span>
                        <span className="font-mono tabular-nums text-emerald-400">{fmtUsd(selected.pay_cents)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-400">Deductions Charged</span>
                        <span className="font-mono tabular-nums text-zinc-200">{fmtUsd(selected.deductions_cents)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-400">Ledger Balance</span>
                        <span
                          className={`font-mono tabular-nums ${
                            (selected.balance_cents ?? 0) > 0 ? "text-rose-400" : "text-zinc-200"
                          }`}
                        >
                          {selected.balance_cents ? fmtUsd(selected.balance_cents) : "$0"}
                        </span>
                      </div>
                    </>
                  )}
                </div>

                <Link
                  href={`/people/${selected.id}${qs}`}
                  className="block w-full text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                >
                  Open Driver Ledger, Documents &amp; Settlements
                </Link>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
