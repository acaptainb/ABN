"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight, Download } from "lucide-react";

export type DocumentRow = {
  id: number;
  title: string;
  category: string;
  category_label: string;
  type_label: string;
  doc_type: string;
  mime: string;
  size_bytes: number;
  expires_on: string | null;
  created_at: string;
  expired: boolean;
  unit_no: string | null;
  truck_id: number | null;
  full_name: string | null;
  person_id: number | null;
  load_number: string | null;
  load_id: number | null;
  uploader: string | null;
};

const fmtSize = (b: number) =>
  b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / (1024 * 1024)).toFixed(1)} MB`;

export function DocumentsTable({
  docs,
  readWithAIAction,
}: {
  docs: DocumentRow[];
  readWithAIAction: (id: number, fd: FormData) => Promise<void>;
}) {
  const [selected, setSelected] = React.useState<DocumentRow | null>(null);

  const columns = React.useMemo<ColumnDef<DocumentRow>[]>(
    () => [
      {
        accessorKey: "title",
        header: "Document",
        cell: ({ row }) => (
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-medium text-zinc-100 truncate">{row.original.title}</span>
            <span className="font-mono text-[10.5px] text-zinc-500">{fmtSize(row.original.size_bytes)}</span>
          </div>
        ),
      },
      {
        id: "type",
        header: "Type",
        accessorFn: (d) => `${d.category_label} ${d.type_label}`,
        cell: ({ row }) => (
          <span className="text-xs text-zinc-300">
            {row.original.category_label} · <span className="text-zinc-400">{row.original.type_label}</span>
          </span>
        ),
      },
      {
        id: "linked",
        header: "Linked to",
        accessorFn: (d) => `${d.unit_no ?? ""} ${d.full_name ?? ""} ${d.load_number ?? ""}`,
        cell: ({ row }) => {
          const x = row.original;
          return (
            <div className="flex flex-wrap gap-1.5 text-xs" onClick={(e) => e.stopPropagation()}>
              {x.truck_id && (
                <Link href={`/trucks/${x.truck_id}?tab=docs`} className="font-mono text-blue-400 hover:underline">
                  TRK {x.unit_no}
                </Link>
              )}
              {x.person_id && (
                <Link href={`/people/${x.person_id}?tab=docs`} className="text-blue-400 hover:underline">
                  {x.full_name}
                </Link>
              )}
              {x.load_id && (
                <Link href={`/dispatch/loads/${x.load_id}`} className="font-mono text-blue-400 hover:underline">
                  #{x.load_number}
                </Link>
              )}
              {!x.truck_id && !x.person_id && !x.load_id && <span className="text-zinc-600">—</span>}
            </div>
          );
        },
      },
      {
        accessorKey: "expires_on",
        header: "Expires",
        cell: ({ row }) => {
          const x = row.original;
          if (!x.expires_on) return <span className="text-zinc-600">—</span>;
          return x.expired ? (
            <Badge variant="rose">expired {x.expires_on.slice(0, 10)}</Badge>
          ) : (
            <span className="font-mono text-xs tabular-nums text-zinc-300">{x.expires_on.slice(0, 10)}</span>
          );
        },
      },
      {
        accessorKey: "created_at",
        header: "Added",
        cell: ({ row }) => (
          <span className="text-xs text-zinc-400">
            <span className="font-mono tabular-nums">{row.original.created_at.slice(0, 10)}</span> · {row.original.uploader ?? "—"}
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
        data={docs}
        searchPlaceholder="Filter loaded documents…"
        onRowClick={(r) => setSelected(r)}
        emptyTitle="No documents match"
        emptySubtitle="Upload registrations, insurance, licenses, rate cons, BOLs, and receipts."
        toolbarExtra={<span>Click row to preview</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="max-w-[640px]">
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div className="min-w-0">
                    <SheetTitle className="truncate">{selected.title}</SheetTitle>
                    <SheetDescription>
                      {selected.category_label} · {selected.type_label} · {fmtSize(selected.size_bytes)}
                    </SheetDescription>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <a
                      href={`/api/documents/${selected.id}?download=1`}
                      className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                    >
                      <Download className="h-3.5 w-3.5" /> Download
                    </a>
                    <a
                      href={`/api/documents/${selected.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                    >
                      Open <ArrowUpRight className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Added</span>
                    <span className="font-mono text-zinc-200">
                      {selected.created_at.slice(0, 10)} by {selected.uploader ?? "—"}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-zinc-400">Expiry</span>
                    {selected.expires_on ? (
                      <Badge variant={selected.expired ? "rose" : "emerald"}>{selected.expires_on.slice(0, 10)}</Badge>
                    ) : (
                      <span className="text-zinc-500">None</span>
                    )}
                  </div>
                  {(selected.truck_id || selected.person_id || selected.load_id) && (
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Linked records</span>
                      <span className="flex gap-2">
                        {selected.truck_id && (
                          <Link href={`/trucks/${selected.truck_id}?tab=docs`} className="font-mono text-blue-400 hover:underline">
                            TRK {selected.unit_no}
                          </Link>
                        )}
                        {selected.person_id && (
                          <Link href={`/people/${selected.person_id}?tab=docs`} className="text-blue-400 hover:underline">
                            {selected.full_name}
                          </Link>
                        )}
                        {selected.load_id && (
                          <Link href={`/dispatch/loads/${selected.load_id}`} className="font-mono text-blue-400 hover:underline">
                            #{selected.load_number}
                          </Link>
                        )}
                      </span>
                    </div>
                  )}
                </div>

                {(selected.category === "load" || selected.category === "financial") && (
                  <form action={readWithAIAction.bind(null, selected.id)}>
                    <button className="primary w-full justify-center">Read with AI → send to AI Inbox</button>
                  </form>
                )}

                <div className="rounded-md border border-[#27272A] bg-[#111114] overflow-hidden">
                  {selected.mime.startsWith("image/") ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/documents/${selected.id}`} alt={selected.title} className="w-full h-auto block" />
                  ) : selected.mime === "application/pdf" ? (
                    <iframe
                      src={`/api/documents/${selected.id}`}
                      title={selected.title}
                      className="w-full h-[520px] border-0 bg-white"
                    />
                  ) : (
                    <div className="p-6 text-center text-xs text-zinc-400">
                      Preview unavailable for <span className="font-mono">{selected.mime}</span>. Use Download or Open above.
                    </div>
                  )}
                </div>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
