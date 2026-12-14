"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

export type AuditRow = {
  id: number;
  ts: string;
  name: string | null;
  table_name: string;
  row_id: number;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

const fmtDt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function changedSummary(r: AuditRow): string {
  if (r.action !== "update" || !r.after || !r.before) return "";
  return Object.keys(r.after)
    .filter((k) => !["updated_at", "updated_by"].includes(k) && JSON.stringify(r.after![k]) !== JSON.stringify(r.before![k]))
    .map((k) => `${k}: ${JSON.stringify(r.before![k])} → ${JSON.stringify(r.after![k])}`)
    .join("; ");
}

export function AuditTable({ rows }: { rows: AuditRow[] }) {
  const [selected, setSelected] = React.useState<AuditRow | null>(null);

  const columns = React.useMemo<ColumnDef<AuditRow>[]>(
    () => [
      {
        accessorKey: "ts",
        header: "When",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{fmtDt(row.original.ts)}</span>,
      },
      {
        accessorKey: "name",
        header: "Who",
        cell: ({ row }) => <span className="text-zinc-200">{row.original.name ?? "system"}</span>,
      },
      {
        accessorKey: "table_name",
        header: "Table",
        cell: ({ row }) => (
          <Link
            href={`/admin/audit?t=${row.original.table_name}`}
            onClick={(e) => e.stopPropagation()}
            className="font-mono text-xs text-blue-400 hover:underline"
          >
            {row.original.table_name}
          </Link>
        ),
      },
      {
        accessorKey: "row_id",
        header: "Row",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.row_id}</span>,
      },
      {
        accessorKey: "action",
        header: "Action",
        cell: ({ row }) => {
          const a = row.original.action;
          return <Badge variant={a === "delete" ? "rose" : a === "insert" ? "emerald" : "sky"}>{a}</Badge>;
        },
      },
      {
        id: "changed",
        header: "Changed",
        accessorFn: (r) => changedSummary(r),
        cell: ({ row }) => (
          <span className="font-mono text-[11px] text-zinc-400 line-clamp-2 max-w-[420px]">
            {changedSummary(row.original) || "—"}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        searchPlaceholder="Filter user, table, changed field…"
        onRowClick={(r) => setSelected(r)}
        toolbarExtra={<span>Click row for JSON diff</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="max-w-[580px]">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="font-mono">
                  {selected.table_name} #{selected.row_id} ({selected.action})
                </SheetTitle>
                <SheetDescription>
                  {selected.name ?? "system"} · {fmtDt(selected.ts)} CT
                </SheetDescription>
              </SheetHeader>
              <SheetBody>
                {selected.before && (
                  <div className="rounded-md border border-[#27272A] bg-[#111114] overflow-hidden">
                    <div className="border-b border-[#27272A] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-rose-400">
                      Before
                    </div>
                    <pre className="p-3 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap overflow-x-auto">
                      {JSON.stringify(selected.before, null, 2)}
                    </pre>
                  </div>
                )}
                {selected.after && (
                  <div className="rounded-md border border-[#27272A] bg-[#111114] overflow-hidden">
                    <div className="border-b border-[#27272A] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                      After
                    </div>
                    <pre className="p-3 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap overflow-x-auto">
                      {JSON.stringify(selected.after, null, 2)}
                    </pre>
                  </div>
                )}
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
