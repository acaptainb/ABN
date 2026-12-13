"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowUpRight } from "lucide-react";

export type InsightFinding = {
  id: number;
  kind?: string;
  category: string;
  severity: string;
  title: string;
  body: string | null;
  amount_cents: number | null;
  is_estimate: boolean;
  link: string | null;
  status: string;
  note: string | null;
  first_seen: string;
  evidence: Record<string, unknown>;
};

export type TruckPerfRow = {
  truck_id: number;
  unit_no: string;
  loads: number;
  revenue_cents: number;
  profit_cents: number | null;
  loaded_miles: number;
  deadhead_miles: number;
  deadhead_pct: number | null;
  busy_days: number;
  utilization_pct: number;
  profit_per_day_cents: number | null;
  revenue_per_mile_cents: number | null;
  on_time_pct: number | null;
  stops_measured: number;
};

export type ForecastRow = {
  plan_id: number;
  truck_id: number;
  unit_no: string;
  title: string;
  status: string;
  miles_left: number | null;
  days_left: number | null;
  miles_per_day: number | null;
  miles_source: string | null;
  est_due_on: string | null;
};

export type TruckRoiRow = {
  truck_id: number;
  unit_no: string;
  year: number | null;
  make: string | null;
  ownership: string;
  gross_cents: number;
  net_cents: number;
  repairs_cents: number;
  service_cost_cents: number;
  downtime_days: number;
  miles: number;
  overdue_plans: number;
};

const CAT: Record<string, string> = { fuel: "Fuel", cost: "Costs", profit: "Profit", fleet: "Fleet", maintenance: "Maintenance" };
const KIND_LABEL: Record<string, string> = {
  mpg_drift: "MPG drift",
  card_cluster: "Card cluster",
  off_hours_fuel: "Off-hours fuel",
  expense_spike: "Expense spike",
  high_cpm: "High cost/mi",
  losing_load: "Losing load",
  losing_lane: "Losing lane",
  profit_change: "Profit swing",
  idle_truck: "Idle truck",
  repeat_repair: "Repeat repair",
  repair_cost_rising: "Rising repairs",
  broker_slow_pay: "Broker slow / short pay",
  lane_rate_floor: "Lane rate floor",
  duplicate_customer: "Possible duplicate customer",
  over_budget: "Over budget",
  dot_file: "DOT files",
};
const SEV: Record<string, { variant: "rose" | "amber" | "neutral"; label: string }> = {
  high: { variant: "rose", label: "Urgent" },
  warn: { variant: "amber", label: "Check" },
  info: { variant: "neutral", label: "Info" },
};

const fmtExact = (c: number | null) =>
  c == null
    ? "—"
    : (c < 0 ? "−" : "") +
      Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtUsd = (c: number | null) =>
  c == null
    ? "—"
    : (c < 0 ? "−" : "") +
      Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

const fmtNum = (n: number | null) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));

export function FindingsList({
  findings,
  canMoney,
  closed,
  dismissAction,
  reopenAction,
}: {
  findings: InsightFinding[];
  canMoney: boolean;
  closed: boolean;
  dismissAction: (id: number, fd: FormData) => Promise<void>;
  reopenAction: (id: number, fd: FormData) => Promise<void>;
}) {
  const [selected, setSelected] = React.useState<InsightFinding | null>(null);

  if (findings.length === 0) {
    return (
      <div className="empty">
        <b>{closed ? "Nothing closed yet" : "Nothing unusual right now"}</b>
        ABN re-checks every 30 minutes as new loads, fuel, bank and repair data arrive.
      </div>
    );
  }

  return (
    <>
      <div className="divide-y divide-[#27272A]">
        {findings.map((x) => {
          const s = SEV[x.severity] ?? SEV.info;
          return (
            <div
              key={x.id}
              className="flex flex-wrap items-start justify-between gap-3 py-3 px-2 hover:bg-[#18181B] rounded-md transition-colors"
            >
              <button
                type="button"
                onClick={() => setSelected(x)}
                className="flex-1 min-w-[240px] text-left border-0 bg-transparent p-0 hover:bg-transparent"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={s.variant}>{s.label}</Badge>
                  {x.kind && <Badge variant="neutral">{KIND_LABEL[x.kind] ?? x.kind.replace(/_/g, " ")}</Badge>}
                  <span className="font-medium text-zinc-100">{x.title}</span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    · {CAT[x.category] ?? x.category} · since {x.first_seen.slice(0, 10)}
                  </span>
                </div>
                {x.body && <div className="mt-1 text-xs text-zinc-400">{x.body}</div>}
                {canMoney && x.amount_cents ? (
                  <div className="mt-1 text-xs text-zinc-300">
                    At stake: <strong className="font-mono tabular-nums text-zinc-100">{fmtExact(x.amount_cents)}</strong>
                    {x.is_estimate && <span className="text-zinc-500"> (estimate)</span>}
                  </div>
                ) : null}
                {x.note && <div className="mt-0.5 text-xs text-zinc-500">Note: {x.note}</div>}
              </button>
              <div className="flex items-center gap-2">
                {x.link && (
                  <Link className="btn small" href={x.link}>
                    Open
                  </Link>
                )}
                <button type="button" className="btn small" onClick={() => setSelected(x)}>
                  Evidence
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent>
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div className="min-w-0">
                    <SheetTitle className="truncate">{selected.title}</SheetTitle>
                    <SheetDescription>
                      {CAT[selected.category] ?? selected.category} · first seen {selected.first_seen.slice(0, 10)}
                    </SheetDescription>
                  </div>
                  {selected.link && (
                    <Link
                      href={selected.link}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                    >
                      Open target <ArrowUpRight className="h-3.5 w-3.5" />
                    </Link>
                  )}
                </div>
              </SheetHeader>
              <SheetBody>
                {selected.body && (
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 text-xs text-zinc-200">
                    {selected.body}
                  </div>
                )}
                {canMoney && selected.amount_cents ? (
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 flex items-center justify-between">
                    <span className="text-xs text-zinc-400">Impact {selected.is_estimate ? "(estimate)" : ""}</span>
                    <span className="font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {fmtExact(selected.amount_cents)}
                    </span>
                  </div>
                ) : null}
                {selected.kind === "duplicate_customer" && selected.evidence?.duplicate_id != null && selected.evidence?.keep_id != null && (
                  <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 flex items-center justify-between gap-2 text-xs">
                    <span className="text-zinc-300">Open duplicate to merge into #{String(selected.evidence.keep_id)}</span>
                    <div className="flex gap-2">
                      <Link className="btn small" href={`/admin/customers/${String(selected.evidence.keep_id)}`}>Keep #{String(selected.evidence.keep_id)}</Link>
                      <Link className="btn small primary" href={`/admin/customers/${String(selected.evidence.duplicate_id)}`}>Merge duplicate →</Link>
                    </div>
                  </div>
                )}
                <div className="rounded-md border border-[#27272A] bg-[#111114] overflow-hidden">
                  <div className="border-b border-[#27272A] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Deterministic Evidence Payload
                  </div>
                  <pre className="p-3 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap overflow-x-auto">
                    {JSON.stringify(selected.evidence, null, 2).slice(0, 4000)}
                  </pre>
                </div>
                {selected.status === "open" ? (
                  <form action={dismissAction.bind(null, selected.id)} className="flex gap-2">
                    <input
                      name="note"
                      placeholder="Dismiss reason (optional)…"
                      aria-label="Reason"
                      className="flex-1"
                    />
                    <button className="primary">Dismiss</button>
                  </form>
                ) : (
                  <form action={reopenAction.bind(null, selected.id)}>
                    <button className="w-full justify-center">Reopen finding</button>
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

export function TruckPerfTable({ rows, canMoney, days }: { rows: TruckPerfRow[]; canMoney: boolean; days: number }) {
  const columns = React.useMemo<ColumnDef<TruckPerfRow>[]>(() => {
    const base: ColumnDef<TruckPerfRow>[] = [
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) => (
          <Link href={`/trucks/${row.original.truck_id}`} className="font-mono font-semibold text-blue-400 hover:underline">
            {row.original.unit_no}
          </Link>
        ),
      },
      {
        accessorKey: "loads",
        header: "Loads",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.loads}</span>,
      },
    ];
    if (canMoney) {
      base.push(
        {
          accessorKey: "profit_per_day_cents",
          header: "Profit / day",
          meta: { align: "right" },
          cell: ({ row }) => (
            <span className={`font-mono font-semibold tabular-nums ${(row.original.profit_per_day_cents ?? 0) < 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {fmtExact(row.original.profit_per_day_cents)}
            </span>
          ),
        },
        {
          accessorKey: "profit_cents",
          header: "Profit",
          meta: { align: "right" },
          cell: ({ row }) => (
            <span className={`font-mono tabular-nums ${(row.original.profit_cents ?? 0) < 0 ? "text-rose-400" : "text-zinc-200"}`}>
              {fmtUsd(row.original.profit_cents)}
            </span>
          ),
        },
        {
          accessorKey: "revenue_per_mile_cents",
          header: "Rev / mi",
          meta: { align: "right" },
          cell: ({ row }) => (
            <span className="font-mono tabular-nums text-zinc-300">
              {row.original.revenue_per_mile_cents != null ? `$${(row.original.revenue_per_mile_cents / 100).toFixed(2)}` : "—"}
            </span>
          ),
        },
      );
    }
    base.push(
      {
        accessorKey: "loaded_miles",
        header: "Loaded mi",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{fmtNum(row.original.loaded_miles)}</span>,
      },
      {
        accessorKey: "deadhead_miles",
        header: "Empty mi",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{fmtNum(row.original.deadhead_miles)}</span>,
      },
      {
        accessorKey: "deadhead_pct",
        header: "Empty %",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-zinc-300">
            {row.original.deadhead_pct != null ? `${row.original.deadhead_pct}%` : "—"}
          </span>
        ),
      },
      {
        accessorKey: "busy_days",
        header: "Days working",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-zinc-300">
            {row.original.busy_days}/{days} <span className="text-zinc-500">({row.original.utilization_pct}%)</span>
          </span>
        ),
      },
      {
        accessorKey: "on_time_pct",
        header: "On time",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-zinc-200">
            {row.original.on_time_pct != null ? `${row.original.on_time_pct}%` : "—"}
            {row.original.stops_measured ? <span className="text-zinc-500"> ({row.original.stops_measured})</span> : ""}
          </span>
        ),
      },
    );
    return base;
  }, [canMoney, days]);

  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter unit…" />;
}

export function ForecastTable({ rows }: { rows: ForecastRow[] }) {
  const columns = React.useMemo<ColumnDef<ForecastRow>[]>(
    () => [
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) => (
          <Link href={`/maintenance?truck=${row.original.truck_id}`} className="font-mono font-semibold text-blue-400 hover:underline">
            {row.original.unit_no}
          </Link>
        ),
      },
      {
        accessorKey: "title",
        header: "Service",
        cell: ({ row }) => <span className="text-zinc-200">{row.original.title}</span>,
      },
      {
        accessorKey: "miles_per_day",
        header: "Miles / day",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-zinc-400">
            {row.original.miles_per_day != null
              ? `${fmtNum(row.original.miles_per_day)} (${row.original.miles_source === "gps" ? "GPS" : "loads"})`
              : "—"}
          </span>
        ),
      },
      {
        id: "left",
        header: "Left",
        meta: { align: "right" },
        accessorFn: (r) => r.miles_left ?? r.days_left ?? 999999,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-zinc-300">
            {[row.original.miles_left != null && `${fmtNum(row.original.miles_left)} mi`, row.original.days_left != null && `${row.original.days_left} d`]
              .filter(Boolean)
              .join(" · ") || "—"}
          </span>
        ),
      },
      {
        accessorKey: "est_due_on",
        header: "Estimated due",
        cell: ({ row }) =>
          row.original.status === "overdue" ? (
            <Badge variant="rose">overdue now</Badge>
          ) : (
            <span className="font-mono text-xs tabular-nums text-zinc-300">
              {row.original.est_due_on ? row.original.est_due_on.slice(0, 10) : "—"}
            </span>
          ),
      },
    ],
    [],
  );

  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter unit or service…" />;
}

export function TruckRoiTable({ rows, canMoney }: { rows: TruckRoiRow[]; canMoney: boolean }) {
  const columns = React.useMemo<ColumnDef<TruckRoiRow>[]>(() => {
    const base: ColumnDef<TruckRoiRow>[] = [
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) => (
          <Link href={`/trucks/${row.original.truck_id}`} className="font-mono font-semibold text-blue-400 hover:underline">
            {row.original.unit_no}
          </Link>
        ),
      },
      {
        id: "spec",
        header: "Year / Make",
        accessorFn: (r) => `${r.year ?? ""} ${r.make ?? ""}`,
        cell: ({ row }) => (
          <span className="text-xs text-zinc-300">
            {[row.original.year, row.original.make].filter(Boolean).join(" ") || "—"}
          </span>
        ),
      },
      {
        accessorKey: "miles",
        header: "12m Miles",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{fmtNum(row.original.miles)}</span>,
      },
      {
        accessorKey: "downtime_days",
        header: "Downtime",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono tabular-nums ${row.original.downtime_days >= 14 ? "text-rose-400" : "text-zinc-300"}`}>
            {row.original.downtime_days}d
          </span>
        ),
      },
      {
        accessorKey: "overdue_plans",
        header: "Overdue PM",
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.overdue_plans > 0 ? <Badge variant="rose">{row.original.overdue_plans}</Badge> : <span className="text-zinc-600">0</span>,
      },
    ];

    if (canMoney) {
      base.splice(
        3,
        0,
        {
          accessorKey: "net_cents",
          header: "12m Net",
          meta: { align: "right" },
          cell: ({ row }) => (
            <span className={`font-mono font-semibold tabular-nums ${row.original.net_cents < 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {fmtUsd(row.original.net_cents)}
            </span>
          ),
        },
        {
          id: "repairs",
          header: "12m Repairs",
          meta: { align: "right" },
          accessorFn: (r) => Math.max(r.repairs_cents, r.service_cost_cents),
          cell: ({ row }) => {
            const rep = Math.max(row.original.repairs_cents, row.original.service_cost_cents);
            return <span className="font-mono tabular-nums text-zinc-200">{fmtUsd(rep)}</span>;
          },
        },
        {
          id: "repair_cpm",
          header: "Repair ¢/mi",
          meta: { align: "right" },
          accessorFn: (r) => {
            const rep = Math.max(r.repairs_cents, r.service_cost_cents);
            return r.miles > 0 ? rep / r.miles : 0;
          },
          cell: ({ row }) => {
            const rep = Math.max(row.original.repairs_cents, row.original.service_cost_cents);
            const cpm = row.original.miles > 0 ? rep / row.original.miles : null;
            return (
              <span className={`font-mono tabular-nums ${cpm != null && cpm > 25 ? "text-amber-400" : "text-zinc-300"}`}>
                {cpm != null ? `${cpm.toFixed(1)}¢` : "—"}
              </span>
            );
          },
        },
      );
    }

    base.push({
      id: "signal",
      header: "ROI Signal",
      cell: ({ row }) => {
        const rep = Math.max(row.original.repairs_cents, row.original.service_cost_cents);
        const cpm = row.original.miles > 0 ? rep / row.original.miles : 0;
        const highBurden =
          (row.original.net_cents < 0 && rep > 500000) ||
          cpm > 30 ||
          row.original.downtime_days >= 20 ||
          (row.original.gross_cents > 0 && rep / row.original.gross_cents > 0.18);
        const watch = cpm > 18 || row.original.downtime_days >= 10 || row.original.overdue_plans > 0;
        return highBurden ? (
          <Badge variant="rose">Evaluate replacement</Badge>
        ) : watch ? (
          <Badge variant="amber">Watch repairs</Badge>
        ) : (
          <Badge variant="emerald">Keep</Badge>
        );
      },
    });
    return base;
  }, [canMoney]);

  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter truck or make…" />;
}
