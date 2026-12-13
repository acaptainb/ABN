"use client";

import * as React from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";
import { cn } from "./utils";

export interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
  searchPlaceholder?: string;
  initialSort?: SortingState;
  maxHeightClass?: string;
  onRowClick?: (row: TData) => void;
  rowClassName?: (row: TData) => string | undefined;
  emptyTitle?: string;
  emptySubtitle?: string;
  toolbarExtra?: React.ReactNode;
}

export function DataTable<TData, TValue>({
  columns,
  data,
  searchPlaceholder,
  initialSort = [],
  maxHeightClass = "max-h-[640px]",
  onRowClick,
  rowClassName,
  emptyTitle = "No rows match",
  emptySubtitle,
  toolbarExtra,
}: DataTableProps<TData, TValue>) {
  const [sorting, setSorting] = React.useState<SortingState>(initialSort);
  const [globalFilter, setGlobalFilter] = React.useState("");

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  const rows = table.getRowModel().rows;

  return (
    <div className="space-y-2.5">
      {(searchPlaceholder || toolbarExtra) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {searchPlaceholder ? (
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                value={globalFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                placeholder={searchPlaceholder}
                className="h-8 w-full rounded-md border border-[#27272A] bg-[#09090B] pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none"
              />
            </div>
          ) : (
            <div />
          )}
          <div className="flex items-center gap-2 text-xs text-zinc-500 font-mono tabular-nums">
            {toolbarExtra}
            <span>{rows.length} rows</span>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="rounded-md border border-[#27272A] bg-[#09090B] px-4 py-8 text-center">
          <div className="text-sm font-medium text-zinc-200">{emptyTitle}</div>
          {emptySubtitle && <div className="mt-1 text-xs text-zinc-500">{emptySubtitle}</div>}
        </div>
      ) : (
        <div className={cn("overflow-auto rounded-md border border-[#27272A] bg-[#09090B]", maxHeightClass)}>
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead className="sticky top-0 z-10 bg-[#111114] border-b border-[#27272A]">
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((header) => {
                    const canSort = header.column.getCanSort();
                    const sorted = header.column.getIsSorted();
                    const meta = header.column.columnDef.meta as { align?: "right" | "left" } | undefined;
                    return (
                      <th
                        key={header.id}
                        className={cn(
                          "px-3 py-2 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 select-none border-b border-[#27272A] bg-[#111114]",
                          meta?.align === "right" && "text-right",
                        )}
                      >
                        {header.isPlaceholder ? null : canSort ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className={cn(
                              "inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 hover:text-zinc-100 hover:bg-transparent",
                              meta?.align === "right" && "ml-auto",
                            )}
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            {sorted === "asc" ? (
                              <ArrowUp className="h-3 w-3 text-zinc-200" />
                            ) : sorted === "desc" ? (
                              <ArrowDown className="h-3 w-3 text-zinc-200" />
                            ) : (
                              <ArrowUpDown className="h-3 w-3 opacity-35" />
                            )}
                          </button>
                        ) : (
                          flexRender(header.column.columnDef.header, header.getContext())
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-[#27272A]/70">
              {rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={cn(
                    "transition-colors hover:bg-[#18181B]",
                    onRowClick && "cursor-pointer",
                    rowClassName?.(row.original),
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta as { align?: "right" | "left" } | undefined;
                    return (
                      <td
                        key={cell.id}
                        className={cn(
                          "px-3 py-2 align-middle text-zinc-200",
                          meta?.align === "right" && "text-right font-mono tabular-nums whitespace-nowrap",
                        )}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
