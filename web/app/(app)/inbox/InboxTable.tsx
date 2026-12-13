"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";

export type InboxRow = {
  id: number;
  kind: string;
  doc_kind: string | null;
  title: string;
  source: string;
  status: string;
  created_at: string;
  checks: { name?: string; ok: boolean; detail?: string }[];
  from_addr: string | null;
  subject: string | null;
  result_load_id: number | null;
  proposal_type: string | null;
  ocr_engine: string | null;
  blur_score: number | null;
  fmcsa_status: string | null;
};

const KIND_META: Record<string, { label: string; variant: "sky" | "emerald" | "amber" | "neutral" }> = {
  load_draft: { label: "New load", variant: "sky" },
  document: { label: "Paperwork", variant: "emerald" },
  payment: { label: "Payment", variant: "amber" },
  proposal: { label: "Proposal", variant: "amber" },
  other: { label: "Other", variant: "neutral" },
};

const fmtDt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export function InboxTable({ items }: { items: InboxRow[] }) {
  const [selected, setSelected] = React.useState<InboxRow | null>(null);

  const columns = React.useMemo<ColumnDef<InboxRow>[]>(
    () => [
      {
        accessorKey: "kind",
        header: "Type",
        cell: ({ row }) => {
          const m = KIND_META[row.original.kind] ?? { label: row.original.kind, variant: "neutral" as const };
          return (
            <div className="flex items-center gap-1">
              <Badge variant={m.variant}>{m.label}</Badge>
              {row.original.proposal_type === "load_revision" && <Badge variant="amber">revision</Badge>}
              {row.original.proposal_type === "invoice_draft" && <Badge variant="emerald">invoice draft</Badge>}
              {row.original.proposal_type === "detention_charge" && <Badge variant="amber">detention</Badge>}
              {row.original.fmcsa_status && (
                <Badge variant={row.original.fmcsa_status === "active" ? "emerald" : "rose"}>
                  FMCSA: {row.original.fmcsa_status}
                </Badge>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "title",
        header: "What the AI found",
        cell: ({ row }) => <span className="font-medium text-zinc-100">{row.original.title}</span>,
      },
      {
        id: "from",
        header: "From / Source",
        accessorFn: (r) => `${r.from_addr ?? r.source} ${r.subject ?? ""}`,
        cell: ({ row }) => {
          const i = row.original;
          return (
            <div className="min-w-0 max-w-[260px]">
              <div className="truncate text-xs text-zinc-300">{i.source === "email" ? i.from_addr ?? "email" : i.source}</div>
              {i.subject && <div className="truncate text-[11px] text-zinc-500">{i.subject}</div>}
            </div>
          );
        },
      },
      {
        id: "checks",
        header: "Checks",
        accessorFn: (r) => (r.checks ?? []).filter((c) => !c.ok).length,
        cell: ({ row }) => {
          const failed = (row.original.checks ?? []).filter((c) => !c.ok).length;
          return failed ? <Badge variant="amber">{failed} to check</Badge> : <Badge variant="emerald">all passed</Badge>;
        },
      },
      {
        accessorKey: "created_at",
        header: "Received",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{fmtDt(row.original.created_at)}</span>,
      },
      {
        id: "result",
        header: "Status",
        accessorFn: (r) => r.status,
        cell: ({ row }) => {
          const i = row.original;
          if (i.result_load_id) {
            return (
              <Link
                href={`/dispatch/loads/${i.result_load_id}`}
                onClick={(e) => e.stopPropagation()}
                className="font-mono text-xs text-blue-400 hover:underline"
              >
                load →
              </Link>
            );
          }
          return <span className="text-xs text-zinc-500">{i.status}</span>;
        },
      },
    ],
    [],
  );

  return (
    <>
      <DataTable
        columns={columns}
        data={items}
        searchPlaceholder="Filter subject, sender, title…"
        onRowClick={(r) => setSelected(r)}
        emptyTitle="Nothing in this view"
        emptySubtitle="New rate confirmations, paperwork, and payments will appear here."
        toolbarExtra={<span>Click row to inspect checks</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent>
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div className="min-w-0">
                    <SheetTitle className="truncate">{selected.title}</SheetTitle>
                    <SheetDescription>
                      {selected.source === "email" ? selected.from_addr ?? "email" : selected.source} · {fmtDt(selected.created_at)}
                    </SheetDescription>
                  </div>
                  <Link
                    href={`/inbox/${selected.id}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Review &amp; Approve <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="flex items-center justify-between rounded-md border border-[#27272A] bg-[#111114] p-3">
                  <Badge variant={(KIND_META[selected.kind] ?? KIND_META.other).variant}>
                    {(KIND_META[selected.kind] ?? KIND_META.other).label}
                  </Badge>
                  <Badge variant={selected.status === "approved" ? "emerald" : selected.status === "rejected" ? "rose" : "amber"}>
                    {selected.status}
                  </Badge>
                </div>

                {selected.subject && (
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 text-xs">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">Email Subject</div>
                    <div className="mt-1 text-zinc-200">{selected.subject}</div>
                  </div>
                )}

                <div className="rounded-md border border-[#27272A] bg-[#111114] overflow-hidden">
                  <div className="border-b border-[#27272A] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Deterministic Code Checks ({(selected.checks ?? []).length})
                  </div>
                  {(selected.checks ?? []).length === 0 ? (
                    <div className="p-3 text-xs text-zinc-500">No checks recorded.</div>
                  ) : (
                    <div className="divide-y divide-[#27272A]/70">
                      {selected.checks.map((c, idx) => (
                        <div key={idx} className="flex items-start gap-2.5 px-3 py-2 text-xs">
                          <Badge variant={c.ok ? "emerald" : "amber"}>{c.ok ? "PASS" : "CHECK"}</Badge>
                          <div className="min-w-0">
                            <div className="font-medium text-zinc-200">{c.name ?? "Check"}</div>
                            {c.detail && <div className="text-zinc-400">{c.detail}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <Link
                  href={`/inbox/${selected.id}`}
                  className="block w-full text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                >
                  Open Full Review &amp; Document Preview
                </Link>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
