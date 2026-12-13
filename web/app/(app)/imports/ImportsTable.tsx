"use client";

import * as React from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

export type ImportBatchRow = {
  id: number;
  source: string;
  filename: string;
  row_count: number;
  inserted: number;
  duplicates: number;
  errors: number;
  imported_at: string;
  who: string | null;
  voided_at: string | null;
  void_reason: string | null;
  period_start: string | null;
  period_end: string | null;
};

const fmtDt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export function ImportsTable({
  batches,
  canManage,
  voidAction,
}: {
  batches: ImportBatchRow[];
  canManage: boolean;
  voidAction: (id: number, fd: FormData) => Promise<void>;
}) {
  const [selected, setSelected] = React.useState<ImportBatchRow | null>(null);

  const columns = React.useMemo<ColumnDef<ImportBatchRow>[]>(
    () => [
      {
        accessorKey: "imported_at",
        header: "When",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{fmtDt(row.original.imported_at)}</span>,
      },
      {
        accessorKey: "source",
        header: "Source",
        cell: ({ row }) => <Badge variant="neutral">{row.original.source}</Badge>,
      },
      {
        accessorKey: "filename",
        header: "File",
        cell: ({ row }) => <span className="font-mono text-xs text-zinc-100">{row.original.filename}</span>,
      },
      {
        id: "period",
        header: "Period",
        accessorFn: (b) => `${b.period_start ?? ""} ${b.period_end ?? ""}`,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-zinc-400">
            {row.original.period_start ?? "—"}
            {row.original.period_end ? ` → ${row.original.period_end}` : ""}
          </span>
        ),
      },
      {
        accessorKey: "row_count",
        header: "Rows",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.row_count}</span>,
      },
      {
        accessorKey: "inserted",
        header: "Inserted",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-emerald-400">{row.original.inserted}</span>,
      },
      {
        accessorKey: "duplicates",
        header: "Dupes",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{row.original.duplicates}</span>,
      },
      {
        accessorKey: "errors",
        header: "Errors",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono tabular-nums ${row.original.errors ? "text-rose-400 font-semibold" : "text-zinc-500"}`}>
            {row.original.errors}
          </span>
        ),
      },
      {
        accessorKey: "who",
        header: "By",
        cell: ({ row }) => <span className="text-xs text-zinc-400">{row.original.who ?? "—"}</span>,
      },
      {
        id: "status",
        header: "Status",
        accessorFn: (b) => (b.voided_at ? "voided" : "active"),
        cell: ({ row }) =>
          row.original.voided_at ? <Badge variant="neutral">voided</Badge> : <Badge variant="emerald">active</Badge>,
      },
    ],
    [],
  );

  return (
    <>
      <DataTable
        columns={columns}
        data={batches}
        searchPlaceholder="Filter file, source, importer…"
        onRowClick={(r) => setSelected(r)}
        rowClassName={(r) => (r.voided_at ? "opacity-50" : undefined)}
        emptyTitle="Nothing imported yet"
        emptySubtitle="Upload fuel card, bank, ELD, or load files above."
        toolbarExtra={<span>Click row for batch drawer</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent>
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="font-mono truncate">{selected.filename}</SheetTitle>
                <SheetDescription>
                  {selected.source} · imported {fmtDt(selected.imported_at)} by {selected.who ?? "—"}
                </SheetDescription>
              </SheetHeader>
              <SheetBody>
                <div className="grid grid-cols-4 gap-2">
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Rows</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums">{selected.row_count}</div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Inserted</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-emerald-400">{selected.inserted}</div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Dupes</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-400">{selected.duplicates}</div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Errors</div>
                    <div className={`mt-1 font-mono text-sm font-semibold tabular-nums ${selected.errors ? "text-rose-400" : "text-zinc-400"}`}>
                      {selected.errors}
                    </div>
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Batch ID</span>
                    <span className="font-mono text-zinc-200">#{selected.id}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Period</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {selected.period_start ?? "—"}
                      {selected.period_end ? ` → ${selected.period_end}` : ""}
                    </span>
                  </div>
                  {selected.voided_at && (
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Voided</span>
                      <span className="text-rose-400">
                        {fmtDt(selected.voided_at)} ({selected.void_reason || "no reason"})
                      </span>
                    </div>
                  )}
                </div>

                {!selected.voided_at && canManage && (
                  <form action={voidAction.bind(null, selected.id)} className="rounded-md border border-rose-500/30 bg-rose-500/5 p-3 space-y-2">
                    <div className="text-xs font-medium text-rose-300">Void this import batch</div>
                    <p className="text-[11px] text-zinc-400">
                      Rows from this batch will no longer count, allowing you to re-import a corrected file.
                    </p>
                    <div className="flex gap-2">
                      <input name="reason" placeholder="Reason for voiding…" className="flex-1" required />
                      <button className="danger small">Void batch</button>
                    </div>
                  </form>
                )}
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
