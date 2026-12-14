"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";
import { closeAlertsBulk } from "./actions";

export type AlertRow = {
  id: number;
  rule_code: string;
  severity: string;
  title: string;
  unit_no: string | null;
  truck_id: number | null;
  full_name: string | null;
  amount_cents: number | null;
  status: string;
  period_start: string | null;
  created_at: string;
  notes: number;
};

const fmtUsd = (c: number | null) =>
  c == null ? "—" : (Math.abs(c) / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function sevVariant(s: string): "rose" | "amber" | "sky" | "neutral" {
  if (s === "high") return "rose";
  if (s === "med") return "amber";
  if (s === "low") return "sky";
  return "neutral";
}

export function AlertsTable({ rows, canApprove = false }: { rows: AlertRow[]; canApprove?: boolean }) {
  const [selectedId, setSelectedId] = React.useState<number | null>(null);
  const [checkedIds, setCheckedIds] = React.useState<Set<number>>(() => new Set());
  const [bulkNote, setBulkNote] = React.useState("");
  const selected = selectedId != null ? rows.find((r) => r.id === selectedId) ?? null : null;

  function toggleRow(id: number) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const columns = React.useMemo<ColumnDef<AlertRow>[]>(
    () => [
      ...(canApprove
        ? [
            {
              id: "pick",
              header: () => {
                const openIds = rows.filter((r) => r.status === "open").map((r) => r.id);
                const allPicked = openIds.length > 0 && openIds.every((id) => checkedIds.has(id));
                return (
                  <input
                    type="checkbox"
                    aria-label="Select all open alerts"
                    checked={allPicked}
                    onChange={(e) => {
                      e.stopPropagation();
                      setCheckedIds(allPicked ? new Set() : new Set(openIds));
                    }}
                  />
                );
              },
              cell: ({ row }: { row: { original: AlertRow } }) =>
                row.original.status === "open" ? (
                  <input
                    type="checkbox"
                    aria-label={`Select alert ${row.original.id}`}
                    checked={checkedIds.has(row.original.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleRow(row.original.id)}
                  />
                ) : null,
            } as ColumnDef<AlertRow>,
          ]
        : []),
      {
        accessorKey: "rule_code",
        header: "Rule",
        cell: ({ row }) => <Badge variant={sevVariant(row.original.severity)}>{row.original.rule_code}</Badge>,
      },
      {
        accessorKey: "title",
        header: "What",
        cell: ({ row }) => <span className="font-medium text-zinc-100">{row.original.title}</span>,
      },
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) =>
          row.original.truck_id ? (
            <Link
              href={`/trucks/${row.original.truck_id}`}
              onClick={(e) => e.stopPropagation()}
              className="font-mono text-xs text-blue-400 hover:underline"
            >
              {row.original.unit_no}
            </Link>
          ) : (
            <span className="text-zinc-500">—</span>
          ),
      },
      {
        accessorKey: "full_name",
        header: "Person",
        cell: ({ row }) => <span className="text-zinc-400">{row.original.full_name ?? "—"}</span>,
      },
      {
        accessorKey: "period_start",
        header: "Period",
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-zinc-400">
            {row.original.period_start ? row.original.period_start.slice(0, 10) : "—"}
          </span>
        ),
      },
      {
        accessorKey: "amount_cents",
        header: "$ at stake",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-zinc-100">
            {row.original.amount_cents ? fmtUsd(row.original.amount_cents) : "—"}
          </span>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <Badge variant={row.original.status === "open" ? "amber" : "emerald"}>{row.original.status}</Badge>
        ),
      },
      {
        accessorKey: "notes",
        header: "Notes",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono text-xs text-zinc-400">{row.original.notes || "—"}</span>,
      },
    ],
    [canApprove, checkedIds, rows],
  );

  return (
    <>
      {canApprove && checkedIds.size > 0 && (
        <form action={closeAlertsBulk} className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-[#27272A] bg-[#09090B] p-2.5 text-xs">
          <input type="hidden" name="alert_ids" value={Array.from(checkedIds).join(",")} />
          <span className="font-mono font-semibold text-zinc-200">{checkedIds.size} selected</span>
          <select name="status" defaultValue="explained" aria-label="Bulk resolution status">
            <option value="explained">Mark explained / expected</option>
            <option value="confirmed">Confirm issue</option>
          </select>
          <input
            name="note"
            value={bulkNote}
            onChange={(e) => setBulkNote(e.target.value)}
            placeholder="Reason / whitelist note (required)…"
            className="flex-1 min-w-[200px]"
            required
          />
          <button
            type="button"
            className="small"
            onClick={() => setBulkNote("Expected operational stop / verified route")}
          >
            Preset: Expected stop
          </button>
          <button
            type="button"
            className="small"
            onClick={() => setBulkNote("Verified receipt / authorized by dispatch")}
          >
            Preset: Verified OK
          </button>
          <button className="primary small">Apply to {checkedIds.size}</button>
        </form>
      )}
      <DataTable
        columns={columns}
        data={rows}
        searchPlaceholder="Filter rule, unit, driver, title…"
        onRowClick={(r) => setSelectedId(r.id)}
        emptyTitle="No matching alerts"
        emptySubtitle="Rules run on imported data. Import a month, then press Run rules."
        toolbarExtra={<span>Click row for alert drawer</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelectedId(null)}>
        <SheetContent>
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div className="min-w-0">
                    <SheetTitle className="truncate">{selected.title}</SheetTitle>
                    <SheetDescription>
                      Rule {selected.rule_code} · {selected.unit_no ? `Truck ${selected.unit_no}` : "Fleet-wide"}
                    </SheetDescription>
                  </div>
                  <Link
                    href={`/alerts/${selected.id}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Investigate &amp; Close <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Rule</div>
                    <div className="mt-1">
                      <Badge variant={sevVariant(selected.severity)}>{selected.rule_code}</Badge>
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">At Stake</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-rose-400">
                      {selected.amount_cents ? fmtUsd(selected.amount_cents) : "—"}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-500">Status</div>
                    <div className="mt-1">
                      <Badge variant={selected.status === "open" ? "amber" : "emerald"}>{selected.status}</Badge>
                    </div>
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Truck</span>
                    <span className="font-mono text-zinc-200">{selected.unit_no ?? "—"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Person</span>
                    <span className="text-zinc-200">{selected.full_name ?? "—"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Period Start</span>
                    <span className="font-mono tabular-nums text-zinc-300">
                      {selected.period_start ? selected.period_start.slice(0, 10) : "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Notes Count</span>
                    <span className="font-mono tabular-nums text-zinc-300">{selected.notes}</span>
                  </div>
                </div>

                {canApprove && selected.status === "open" && (
                  <form action={closeAlertsBulk} className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">Quick Resolve</div>
                    <input type="hidden" name="alert_ids" value={selected.id} />
                    <select name="status" defaultValue="explained" className="w-full">
                      <option value="explained">Mark explained / expected</option>
                      <option value="confirmed">Confirm issue</option>
                    </select>
                    <input name="note" placeholder="Explanation note (required)…" className="w-full" required />
                    <button className="primary w-full justify-center">Save resolution</button>
                  </form>
                )}

                <Link
                  href={`/alerts/${selected.id}`}
                  className="block w-full text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                >
                  Open Evidence, Notes &amp; Resolution Form
                </Link>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
