"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";

export type FuelFillRow = {
  id: number;
  ts: string;
  unit_no: string | null;
  truck_id: number | null;
  merchant: string;
  city: string;
  state: string;
  product: string;
  gallons: number | null;
  tractor_gal: number | null;
  reefer_gal: number | null;
  def_gal: number | null;
  amount_cents: number;
  card_last4: string;
  provider: string;
  tank: number | null;
  flags: string[] | null;
};

const fmtDt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const fmtExact = (c: number) =>
  (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function FuelTable({ rows, flaggedOnly }: { rows: FuelFillRow[]; flaggedOnly: boolean }) {
  const columns = React.useMemo<ColumnDef<FuelFillRow>[]>(
    () => [
      {
        accessorKey: "ts",
        header: "When",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{fmtDt(row.original.ts)}</span>,
      },
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) =>
          row.original.truck_id ? (
            <Link href={`/trucks/${row.original.truck_id}`} className="font-mono font-semibold text-blue-400 hover:underline">
              {row.original.unit_no}
            </Link>
          ) : (
            <span className="text-xs text-rose-400">unassigned</span>
          ),
      },
      {
        id: "card",
        header: "Card",
        accessorFn: (r) => `${r.provider} ${r.card_last4}`,
        cell: ({ row }) => (
          <span className="font-mono text-xs text-zinc-300">
            {row.original.provider} {row.original.card_last4}
          </span>
        ),
      },
      {
        id: "where",
        header: "Where",
        accessorFn: (r) => `${r.merchant} ${r.city} ${r.state}`,
        cell: ({ row }) => (
          <span>
            <span className="text-zinc-100">{row.original.merchant}</span>{" "}
            <span className="text-xs text-zinc-500">
              {row.original.city}, {row.original.state}
            </span>
          </span>
        ),
      },
      {
        accessorKey: "product",
        header: "Product",
        cell: ({ row }) =>
          row.original.product === "diesel" ? (
            <span className="text-xs text-zinc-300">diesel</span>
          ) : (
            <Badge variant="amber">{row.original.product}</Badge>
          ),
      },
      {
        id: "gallons",
        header: "Gal (Trk / Rfr / DEF)",
        meta: { align: "right" },
        accessorFn: (r) => r.gallons ?? 0,
        cell: ({ row }) => {
          const x = row.original;
          const parts = [
            x.tractor_gal ? `T ${x.tractor_gal.toFixed(1)}` : null,
            x.reefer_gal ? `R ${x.reefer_gal.toFixed(1)}` : null,
            x.def_gal ? `D ${x.def_gal.toFixed(1)}` : null,
          ].filter(Boolean);
          return (
            <div className="text-right font-mono tabular-nums">
              <div className="text-zinc-200">{x.gallons != null ? x.gallons.toFixed(1) : "—"}</div>
              {parts.length > 0 && <div className="text-[10px] text-zinc-500">{parts.join(" · ")}</div>}
            </div>
          );
        },
      },
      {
        accessorKey: "amount_cents",
        header: "Amount",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-100">{fmtExact(row.original.amount_cents)}</span>,
      },
      {
        id: "flags",
        header: "Flags",
        accessorFn: (x) => (x.flags ?? []).join(" "),
        cell: ({ row }) => {
          const x = row.original;
          const tractor = x.tractor_gal ?? x.gallons;
          const over = x.tank && tractor && tractor > x.tank * 1.05;
          return (
            <div className="flex flex-wrap gap-1">
              {over && <Badge variant="rose">over tank</Badge>}
              {x.flags?.map((r) => (
                <Badge key={r} variant="rose">
                  {r}
                </Badge>
              ))}
            </div>
          );
        },
      },
    ],
    [],
  );

  return (
    <DataTable
      columns={columns}
      data={rows}
      searchPlaceholder="Filter truck, merchant, city, card…"
      emptyTitle={flaggedOnly ? "No flagged fills this month" : "No fills this month"}
    />
  );
}
