"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";

export type SettlementRow = {
  id: number;
  full_name: string;
  person_id: number;
  unit_no: string;
  short_name: string;
  period_start: string;
  period_end: string;
  gross_cents: number;
  pay_cents: number;
  deductions_cents: number;
  net_cents: number;
  status: string;
  pending: number;
  flags: boolean;
};

const fmtExact = (c: number) =>
  (c < 0 ? "−" : "") +
  Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function SettlementsTable({ rows }: { rows: SettlementRow[] }) {
  const [selected, setSelected] = React.useState<SettlementRow | null>(null);

  const columns = React.useMemo<ColumnDef<SettlementRow>[]>(
    () => [
      {
        accessorKey: "full_name",
        header: "Person",
        cell: ({ row }) => <span className="font-medium text-zinc-100">{row.original.full_name}</span>,
      },
      {
        id: "truck",
        header: "Truck",
        accessorFn: (s) => `${s.unit_no} ${s.short_name}`,
        cell: ({ row }) => (
          <span className="font-mono text-xs text-zinc-200">
            {row.original.unit_no} <span className="text-zinc-500">{row.original.short_name}</span>
          </span>
        ),
      },
      {
        accessorKey: "period_start",
        header: "Period",
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-zinc-400">
            {row.original.period_start?.slice(0, 10)} – {row.original.period_end?.slice(0, 10)}
          </span>
        ),
      },
      {
        accessorKey: "gross_cents",
        header: "Gross",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{fmtExact(row.original.gross_cents)}</span>,
      },
      {
        accessorKey: "pay_cents",
        header: "Pay",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-300">{fmtExact(row.original.pay_cents)}</span>,
      },
      {
        accessorKey: "deductions_cents",
        header: "Deductions",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-rose-400">{fmtExact(row.original.deductions_cents)}</span>,
      },
      {
        accessorKey: "net_cents",
        header: "Net",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono font-semibold tabular-nums text-zinc-100">{fmtExact(row.original.net_cents)}</span>,
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => {
          const s = row.original;
          return (
            <div className="flex flex-wrap gap-1">
              <Badge variant={s.status === "paid" ? "emerald" : s.status === "draft" ? "amber" : s.status === "approved" ? "sky" : "neutral"}>
                {s.status}
              </Badge>
              {s.pending > 0 && <Badge variant="rose">{s.pending} confirm</Badge>}
              {s.flags && s.status === "draft" && <Badge variant="amber">notes</Badge>}
            </div>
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
        searchPlaceholder="Filter driver, truck, company…"
        onRowClick={(r) => setSelected(r)}
        rowClassName={(r) => (r.status === "void" ? "opacity-50" : undefined)}
        emptyTitle="No settlements yet"
        emptySubtitle="Start a run for a company and pay period."
        toolbarExtra={<span>Click row for settlement drawer</span>}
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
                      Truck {selected.unit_no} · {selected.short_name} · {selected.period_start?.slice(0, 10)} – {selected.period_end?.slice(0, 10)}
                    </SheetDescription>
                  </div>
                  <Link
                    href={`/settlements/${selected.id}`}
                    className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Review &amp; Approve <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Gross</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {fmtExact(selected.gross_cents)}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Net Settlement</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-emerald-400">
                      {fmtExact(selected.net_cents)}
                    </div>
                  </div>
                </div>
                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Driver / Owner Pay</span>
                    <span className="font-mono tabular-nums text-zinc-200">{fmtExact(selected.pay_cents)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Deductions</span>
                    <span className="font-mono tabular-nums text-rose-400">−{fmtExact(selected.deductions_cents)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-zinc-400">Status</span>
                    <Badge variant={selected.status === "paid" ? "emerald" : selected.status === "draft" ? "amber" : "sky"}>
                      {selected.status}
                    </Badge>
                  </div>
                  {selected.pending > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-400">Lines awaiting confirmation</span>
                      <Badge variant="rose">{selected.pending}</Badge>
                    </div>
                  )}
                </div>
                <div className="flex gap-2">
                  <Link
                    href={`/settlements/${selected.id}`}
                    className="flex-1 text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                  >
                    Open Full Line-Item Statement
                  </Link>
                  <Link
                    href={`/statement/${selected.id}`}
                    className="rounded-md border border-[#27272A] bg-[#18181B] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Print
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
