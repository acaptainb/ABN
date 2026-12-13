"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";

export type InvoiceRow = {
  invoice_id: number;
  invoice_number: string;
  customer: string;
  issue_date: string;
  due_date: string;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
  display_status: string;
  days_overdue: number;
};

const fmtExact = (c: number) =>
  (c < 0 ? "−" : "") +
  Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function tone(s: string): "emerald" | "amber" | "rose" | "sky" | "neutral" {
  if (s === "paid") return "emerald";
  if (s === "overdue") return "rose";
  if (s === "partial") return "amber";
  if (s === "sent") return "sky";
  return "neutral";
}

export function InvoicesTable({ rows, status }: { rows: InvoiceRow[]; status: string }) {
  const [selected, setSelected] = React.useState<InvoiceRow | null>(null);

  const columns = React.useMemo<ColumnDef<InvoiceRow>[]>(
    () => [
      {
        accessorKey: "invoice_number",
        header: "Invoice",
        cell: ({ row }) => <span className="font-mono font-semibold text-zinc-100">{row.original.invoice_number}</span>,
      },
      {
        accessorKey: "customer",
        header: "Customer",
        cell: ({ row }) => <span className="text-zinc-200">{row.original.customer}</span>,
      },
      {
        accessorKey: "issue_date",
        header: "Issued",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.issue_date?.slice(0, 10)}</span>,
      },
      {
        accessorKey: "due_date",
        header: "Due",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.due_date?.slice(0, 10)}</span>,
      },
      {
        accessorKey: "total_cents",
        header: "Total",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{fmtExact(Number(row.original.total_cents))}</span>,
      },
      {
        accessorKey: "paid_cents",
        header: "Paid",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{fmtExact(Number(row.original.paid_cents))}</span>,
      },
      {
        accessorKey: "balance_cents",
        header: "Balance",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono font-semibold tabular-nums ${Number(row.original.balance_cents) > 0 ? "text-zinc-100" : "text-zinc-500"}`}>
            {fmtExact(Number(row.original.balance_cents))}
          </span>
        ),
      },
      {
        accessorKey: "display_status",
        header: "Status",
        cell: ({ row }) => {
          const r = row.original;
          return (
            <Badge variant={tone(r.display_status)}>
              {r.display_status}
              {r.display_status === "overdue" ? ` ${r.days_overdue}d` : ""}
            </Badge>
          );
        },
      },
    ],
    [],
  );

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        searchPlaceholder="Filter invoice #, broker…"
        onRowClick={(r) => setSelected(r)}
        emptyTitle={`No invoices${status ? ` (${status})` : " yet"}`}
        emptySubtitle="Invoices are made from delivered broker loads."
        toolbarExtra={<span>Click row for invoice drawer</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent>
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div>
                    <SheetTitle className="font-mono">Invoice {selected.invoice_number}</SheetTitle>
                    <SheetDescription>{selected.customer}</SheetDescription>
                  </div>
                  <Link
                    href={`/finance/invoices/${selected.invoice_id}`}
                    className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Full invoice <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Total</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {fmtExact(Number(selected.total_cents))}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Paid</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-emerald-400">
                      {fmtExact(Number(selected.paid_cents))}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Balance</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {fmtExact(Number(selected.balance_cents))}
                    </div>
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between items-center">
                    <span className="text-zinc-400">Status</span>
                    <Badge variant={tone(selected.display_status)}>
                      {selected.display_status}
                      {selected.display_status === "overdue" ? ` (${selected.days_overdue}d overdue)` : ""}
                    </Badge>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Issued Date</span>
                    <span className="font-mono tabular-nums text-zinc-200">{selected.issue_date?.slice(0, 10)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Due Date</span>
                    <span className="font-mono tabular-nums text-zinc-200">{selected.due_date?.slice(0, 10)}</span>
                  </div>
                </div>

                <div className="flex gap-2">
                  <Link
                    href={`/finance/invoices/${selected.invoice_id}`}
                    className="flex-1 text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                  >
                    Manage Lines, Payments &amp; Send
                  </Link>
                  <Link
                    href={`/invoice/${selected.invoice_id}`}
                    className="rounded-md border border-[#27272A] bg-[#18181B] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Print / PDF
                  </Link>
                </div>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
