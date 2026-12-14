"use client";

import * as React from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";

export type PnlReportRow = { short_name: string; month: string; gross_cents: number; net_cents: number; overhead_cents: number };
export type ProfitReportRow = {
  key: string;
  label: string;
  href: string | null;
  n: number;
  revenue: number;
  pay: number;
  expenses: number;
  fuel: number;
  miles: number | null;
  est: number;
};
export type IftaRow = { state: string; miles: number; gallons: number; gps_miles: number };
export type IftaEntityRow = { entity: string | null; usdot: string | null; state: string; miles: number; gallons: number; gps_miles: number };
export type BridgeRow = {
  short_name: string;
  month: string;
  booked_cents: number;
  in_transit_start_cents: number;
  in_transit_end_cents: number;
  in_transit_end_loads: number;
  delivered_cents: number;
  cash_cents: number;
  receivable_change_cents: number;
};
export type BrokerScoreRow = {
  customer_id: number;
  name: string;
  mc: string | null;
  payment_terms_days: number;
  fmcsa_status: string | null;
  loads: number;
  revenue_cents: number;
  invoices: number;
  invoices_paid: number;
  avg_days_to_pay: number | null;
  avg_days_late: number | null;
  paid_on_time_pct: number | null;
  open_cents: number;
  overdue_cents: number;
  short_pay_loads: number;
  short_pay_cents: number;
};
export type YtdPayRow = {
  company: string;
  person_id: number;
  full_name: string;
  role: string;
  employment_type: string | null;
  address: string | null;
  settlements: number;
  pay_cents: number;
  additions_cents: number;
  deductions_cents: number;
  net_cents: number;
};
export type UnmatchedLoadRow = { id: number; trip_id: string; pu_date: string; dispatched_name: string | null; revenue_cents: number; unit_no: string | null };
export type OnTimeReportRow = {
  key: string;
  label: string;
  stops: number;
  on_time: number;
  late: number;
  on_time_pct: number | null;
  avg_late_min: number | null;
  avg_dwell_min: number | null;
  detention_stops: number;
};
export type DriverScoreRow = {
  person_id: number;
  full_name: string;
  role: string;
  loads: number;
  revenue_cents: number;
  loaded_miles: number;
  on_time_pct: number | null;
  avg_pod_hours: number | null;
  open_alerts: number;
};

export function CsvButton({ filename, rows }: { filename: string; rows: Record<string, unknown>[] }) {
  if (!rows.length) return null;
  function download() {
    const keys = Object.keys(rows[0]);
    const esc = (v: unknown) => {
      const s = v == null ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [keys.join(","), ...rows.map((r) => keys.map((k) => esc(r[k])).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }
  return (
    <button type="button" className="small" onClick={download}>
      Export CSV
    </button>
  );
}

const fmtUsd = (c: number, sign = false) => {
  const abs = Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  if (c < 0) return `−${abs}`;
  if (sign && c > 0) return `+${abs}`;
  return abs;
};

const fmtExact = (c: number) =>
  (c < 0 ? "−" : "") +
  Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function PnlTable({ rows }: { rows: PnlReportRow[] }) {
  const columns = React.useMemo<ColumnDef<PnlReportRow>[]>(
    () => [
      {
        accessorKey: "month",
        header: "Month",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-200">{row.original.month.slice(0, 7)}</span>,
      },
      {
        accessorKey: "short_name",
        header: "Company",
        cell: ({ row }) => <span className="font-medium text-zinc-100">{row.original.short_name}</span>,
      },
      {
        accessorKey: "gross_cents",
        header: "Gross",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{fmtUsd(row.original.gross_cents)}</span>,
      },
      {
        accessorKey: "overhead_cents",
        header: "Overhead",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{fmtUsd(row.original.overhead_cents)}</span>,
      },
      {
        accessorKey: "net_cents",
        header: "Net",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono font-semibold tabular-nums ${row.original.net_cents < 0 ? "text-rose-400" : "text-emerald-400"}`}>
            {fmtUsd(row.original.net_cents, true)}
          </span>
        ),
      },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter month or company…" />;
}

export function ProfitReportTable({ rows, kind }: { rows: ProfitReportRow[]; kind: "loads" | "drivers" | "customers" | "lanes" }) {
  const labelTitle = kind === "loads" ? "Load" : kind === "drivers" ? "Driver" : kind === "customers" ? "Customer" : "Lane";
  const columns = React.useMemo<ColumnDef<ProfitReportRow>[]>(() => {
    const cols: ColumnDef<ProfitReportRow>[] = [
      {
        accessorKey: "label",
        header: labelTitle,
        cell: ({ row }) => {
          const x = row.original;
          return (
            <div className="flex items-center gap-2">
              {x.href ? (
                <Link href={x.href} className="font-medium text-blue-400 hover:underline">
                  {x.label}
                </Link>
              ) : (
                <span className="font-medium text-zinc-100">{x.label}</span>
              )}
              {x.est > 0 && <Badge variant="sky">{kind === "loads" ? "estimated" : `${x.est} est.`}</Badge>}
            </div>
          );
        },
      },
    ];
    if (kind !== "loads") {
      cols.push({
        accessorKey: "n",
        header: "Loads",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.n}</span>,
      });
    }
    cols.push(
      {
        accessorKey: "revenue",
        header: "Revenue",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{fmtUsd(Number(row.original.revenue))}</span>,
      },
      {
        accessorKey: "pay",
        header: "Pay",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-300">{fmtUsd(Number(row.original.pay))}</span>,
      },
      {
        accessorKey: "expenses",
        header: "Expenses",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{fmtUsd(Number(row.original.expenses))}</span>,
      },
      {
        accessorKey: "fuel",
        header: "Fuel share",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{fmtUsd(Number(row.original.fuel))}</span>,
      },
      {
        id: "profit",
        header: "Profit",
        meta: { align: "right" },
        accessorFn: (x) => Number(x.revenue) - Number(x.pay) - Number(x.expenses) - Number(x.fuel),
        cell: ({ row }) => {
          const x = row.original;
          const profit = Number(x.revenue) - Number(x.pay) - Number(x.expenses) - Number(x.fuel);
          return (
            <span className={`font-mono font-semibold tabular-nums ${profit < 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {fmtUsd(profit, true)}
            </span>
          );
        },
      },
      {
        id: "margin",
        header: "Margin",
        meta: { align: "right" },
        accessorFn: (x) => {
          const rev = Number(x.revenue);
          const profit = rev - Number(x.pay) - Number(x.expenses) - Number(x.fuel);
          return rev ? (100 * profit) / rev : null;
        },
        cell: ({ row }) => {
          const x = row.original;
          const rev = Number(x.revenue);
          const profit = rev - Number(x.pay) - Number(x.expenses) - Number(x.fuel);
          return (
            <span className="font-mono tabular-nums text-zinc-300">
              {rev ? `${((100 * profit) / rev).toFixed(1)}%` : "—"}
            </span>
          );
        },
      },
      {
        id: "rpm",
        header: "Rev / mi",
        meta: { align: "right" },
        accessorFn: (x) => (x.miles ? Number(x.revenue) / Number(x.miles) : null),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-zinc-300">
            {row.original.miles ? fmtExact(Number(row.original.revenue) / Number(row.original.miles)) : "—"}
          </span>
        ),
      },
    );
    return cols;
  }, [kind, labelTitle]);

  return <DataTable columns={columns} data={rows} searchPlaceholder={`Filter ${labelTitle.toLowerCase()}…`} />;
}

export function IftaTable({ rows, fleetMpg }: { rows: IftaRow[]; fleetMpg: number | null }) {
  const columns = React.useMemo<ColumnDef<IftaRow>[]>(
    () => [
      {
        accessorKey: "state",
        header: "State",
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <span className="font-mono font-semibold text-zinc-100">{row.original.state}</span>
            {row.original.state === "ZZ" && <Badge variant="neutral">outside US</Badge>}
          </div>
        ),
      },
      {
        accessorKey: "miles",
        header: "Miles",
        meta: { align: "right" },
        cell: ({ row }) => {
          const gps = Number(row.original.gps_miles ?? 0);
          return (
            <div className="inline-flex items-center gap-1.5 justify-end">
              <span className="font-mono tabular-nums">{Math.round(Number(row.original.miles)).toLocaleString()}</span>
              {gps >= 0.5 && (
                <Badge variant="sky" title={`${Math.round(gps).toLocaleString()} mi filled from GPS`}>
                  {Math.round(gps) >= Math.round(Number(row.original.miles)) ? "from GPS" : `${Math.round(gps).toLocaleString()} from GPS`}
                </Badge>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "gallons",
        header: "Tractor gal bought",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums">{Number(row.original.gallons).toFixed(1)}</span>,
      },
      {
        id: "used",
        header: "Gallons used",
        meta: { align: "right" },
        accessorFn: (x) => (fleetMpg ? Number(x.miles) / fleetMpg : 0),
        cell: ({ row }) => {
          const used = fleetMpg ? Number(row.original.miles) / fleetMpg : 0;
          return <span className="font-mono tabular-nums text-zinc-400">{used.toFixed(1)}</span>;
        },
      },
      {
        id: "net",
        header: "Net gallons",
        meta: { align: "right" },
        accessorFn: (x) => (fleetMpg ? Number(x.miles) / fleetMpg : 0) - Number(x.gallons),
        cell: ({ row }) => {
          const used = fleetMpg ? Number(row.original.miles) / fleetMpg : 0;
          const net = used - Number(row.original.gallons);
          return (
            <span className={`font-mono font-semibold tabular-nums ${net > 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {net > 0 ? "+" : ""}
              {net.toFixed(1)}
            </span>
          );
        },
      },
    ],
    [fleetMpg],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter state…" />;
}

export function IftaEntityTable({ rows }: { rows: IftaEntityRow[] }) {
  const columns = React.useMemo<ColumnDef<IftaEntityRow>[]>(
    () => [
      {
        id: "entity",
        header: "Company / USDOT",
        accessorFn: (r) => `${r.entity ?? "Unassigned"} ${r.usdot ?? ""}`,
        cell: ({ row }) => (
          <span>
            <span className="font-medium text-zinc-100">{row.original.entity ?? "Unassigned"}</span>
            {row.original.usdot && <span className="ml-1.5 font-mono text-[11px] text-zinc-500">DOT {row.original.usdot}</span>}
          </span>
        ),
      },
      {
        accessorKey: "state",
        header: "State",
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <span className="font-mono font-semibold">{row.original.state}</span>
            {row.original.state === "ZZ" && <Badge variant="neutral">outside US</Badge>}
          </div>
        ),
      },
      {
        accessorKey: "miles",
        header: "Miles",
        meta: { align: "right" },
        cell: ({ row }) => {
          const gps = Number(row.original.gps_miles ?? 0);
          return (
            <div className="inline-flex items-center gap-1.5 justify-end">
              <span className="font-mono tabular-nums">{Math.round(Number(row.original.miles)).toLocaleString()}</span>
              {gps >= 0.5 && (
                <Badge variant="sky" title={`${Math.round(gps).toLocaleString()} mi filled from GPS`}>
                  {Math.round(gps) >= Math.round(Number(row.original.miles)) ? "from GPS" : `${Math.round(gps).toLocaleString()} from GPS`}
                </Badge>
              )}
            </div>
          );
        },
      },
      { accessorKey: "gallons", header: "Tractor gal", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{Number(row.original.gallons).toFixed(1)}</span> },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter company, DOT, state…" maxHeightClass="max-h-[420px]" />;
}

export function BridgeTable({ rows }: { rows: BridgeRow[] }) {
  const columns = React.useMemo<ColumnDef<BridgeRow>[]>(
    () => [
      { accessorKey: "month", header: "Month", cell: ({ row }) => <span className="font-mono text-xs text-zinc-300">{row.original.month.slice(0, 7)}</span> },
      { accessorKey: "short_name", header: "Company", cell: ({ row }) => <span className="font-medium text-zinc-100">{row.original.short_name}</span> },
      { accessorKey: "booked_cents", header: "Booked", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{fmtUsd(row.original.booked_cents)}</span> },
      { accessorKey: "in_transit_start_cents", header: "+ Transit Start", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-300">{fmtUsd(row.original.in_transit_start_cents)}</span> },
      {
        accessorKey: "in_transit_end_cents",
        header: "− Transit End",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-amber-400">
            {fmtUsd(row.original.in_transit_end_cents)}{" "}
            <span className="text-[10.5px] text-zinc-500">({row.original.in_transit_end_loads})</span>
          </span>
        ),
      },
      { accessorKey: "delivered_cents", header: "= Delivered", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono font-semibold tabular-nums text-zinc-100">{fmtUsd(row.original.delivered_cents)}</span> },
      { accessorKey: "cash_cents", header: "− Cash In", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums text-emerald-400">{fmtUsd(row.original.cash_cents)}</span> },
      {
        accessorKey: "receivable_change_cents",
        header: "= AR Change",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono font-semibold tabular-nums ${row.original.receivable_change_cents > 0 ? "text-amber-400" : "text-emerald-400"}`}>
            {fmtUsd(row.original.receivable_change_cents, true)}
          </span>
        ),
      },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter month or company…" />;
}

export function BrokerScorecardTable({ rows }: { rows: BrokerScoreRow[] }) {
  const columns = React.useMemo<ColumnDef<BrokerScoreRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Broker / Customer",
        cell: ({ row }) => (
          <div>
            <div className="font-medium text-zinc-100">{row.original.name}</div>
            <div className="font-mono text-[10.5px] text-zinc-500">
              {row.original.mc ? `MC ${row.original.mc}` : "No MC"} · terms {row.original.payment_terms_days}d
            </div>
          </div>
        ),
      },
      {
        accessorKey: "fmcsa_status",
        header: "FMCSA",
        cell: ({ row }) => {
          const s = row.original.fmcsa_status;
          if (!s) return <span className="text-zinc-600">—</span>;
          return <Badge variant={s === "active" ? "emerald" : "rose"}>{s}</Badge>;
        },
      },
      { accessorKey: "loads", header: "Loads", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.loads}</span> },
      { accessorKey: "revenue_cents", header: "Revenue", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{fmtUsd(row.original.revenue_cents)}</span> },
      {
        accessorKey: "avg_days_to_pay",
        header: "Avg pay",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-zinc-200">
            {row.original.avg_days_to_pay != null ? `${row.original.avg_days_to_pay}d` : "—"}
          </span>
        ),
      },
      {
        accessorKey: "paid_on_time_pct",
        header: "On-time %",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span
            className={`font-mono tabular-nums ${
              row.original.paid_on_time_pct != null && row.original.paid_on_time_pct < 80 ? "text-amber-400" : "text-emerald-400"
            }`}
          >
            {row.original.paid_on_time_pct != null ? `${row.original.paid_on_time_pct}%` : "—"}
          </span>
        ),
      },
      {
        accessorKey: "overdue_cents",
        header: "Overdue",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono tabular-nums ${row.original.overdue_cents > 0 ? "text-rose-400 font-semibold" : "text-zinc-500"}`}>
            {fmtUsd(row.original.overdue_cents)}
          </span>
        ),
      },
      {
        accessorKey: "short_pay_cents",
        header: "Short-paid",
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.short_pay_loads > 0 ? (
            <span className="font-mono tabular-nums text-rose-400">
              {fmtUsd(row.original.short_pay_cents)} <span className="text-[10.5px]">({row.original.short_pay_loads})</span>
            </span>
          ) : (
            <span className="text-zinc-600">—</span>
          ),
      },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter broker, MC…" />;
}

export function YtdPayTable({ rows }: { rows: YtdPayRow[] }) {
  const columns = React.useMemo<ColumnDef<YtdPayRow>[]>(
    () => [
      { accessorKey: "company", header: "Company", cell: ({ row }) => <span className="font-medium text-zinc-200">{row.original.company}</span> },
      {
        accessorKey: "full_name",
        header: "Person",
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <Link href={`/people/${r.person_id}`} className="font-medium text-blue-400 hover:underline">
                  {r.full_name}
                </Link>
                <Badge variant="neutral">{r.role}</Badge>
                {r.employment_type && <Badge variant="sky">{r.employment_type}</Badge>}
              </div>
              {r.address && <div className="text-[11px] text-zinc-500">{r.address}</div>}
            </div>
          );
        },
      },
      { accessorKey: "settlements", header: "Settlements", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.settlements}</span> },
      { accessorKey: "pay_cents", header: "Pay before ded.", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{fmtExact(Number(row.original.pay_cents))}</span> },
      { accessorKey: "additions_cents", header: "Additions", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums text-emerald-400">{fmtExact(Number(row.original.additions_cents))}</span> },
      { accessorKey: "deductions_cents", header: "Deductions", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums text-rose-400">{fmtExact(Number(row.original.deductions_cents))}</span> },
      { accessorKey: "net_cents", header: "Net paid", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono font-semibold tabular-nums">{fmtExact(Number(row.original.net_cents))}</span> },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter company, person, address…" />;
}

export function UnmatchedTable({ rows }: { rows: UnmatchedLoadRow[] }) {
  const columns = React.useMemo<ColumnDef<UnmatchedLoadRow>[]>(
    () => [
      { accessorKey: "pu_date", header: "Pickup", cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.pu_date?.slice(0, 10)}</span> },
      { accessorKey: "trip_id", header: "Trip", cell: ({ row }) => <span className="font-mono text-zinc-100">{row.original.trip_id}</span> },
      { accessorKey: "dispatched_name", header: "Dispatched as", cell: ({ row }) => <span className="text-zinc-300">{row.original.dispatched_name ?? "—"}</span> },
      { accessorKey: "unit_no", header: "Truck", cell: ({ row }) => row.original.unit_no ? <span className="font-mono">{row.original.unit_no}</span> : <Badge variant="rose">?</Badge> },
      { accessorKey: "revenue_cents", header: "Revenue", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{fmtExact(row.original.revenue_cents)}</span> },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter trip or name…" emptyTitle="Everything is matched" />;
}

export function OnTimeTable({ rows }: { rows: OnTimeReportRow[] }) {
  const columns = React.useMemo<ColumnDef<OnTimeReportRow>[]>(
    () => [
      { accessorKey: "label", header: "Facility / Broker", cell: ({ row }) => <span className="font-medium text-zinc-100">{row.original.label}</span> },
      { accessorKey: "stops", header: "Stops", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.stops}</span> },
      {
        accessorKey: "on_time_pct",
        header: "On-Time %",
        meta: { align: "right" },
        cell: ({ row }) => {
          const v = row.original.on_time_pct;
          if (v == null) return <span className="text-zinc-600">—</span>;
          return <span className={`font-mono tabular-nums font-medium ${v < 85 ? "text-amber-400" : "text-emerald-400"}`}>{v.toFixed(0)}%</span>;
        },
      },
      { accessorKey: "late", header: "Late stops", meta: { align: "right" }, cell: ({ row }) => <span className={`font-mono tabular-nums ${row.original.late > 0 ? "text-rose-400" : "text-zinc-500"}`}>{row.original.late}</span> },
      {
        accessorKey: "avg_late_min",
        header: "Avg late",
        meta: { align: "right" },
        cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{row.original.avg_late_min != null ? `${Math.round(row.original.avg_late_min)}m` : "—"}</span>,
      },
      {
        accessorKey: "avg_dwell_min",
        header: "Avg dwell",
        meta: { align: "right" },
        cell: ({ row }) => {
          const m = row.original.avg_dwell_min;
          if (m == null) return <span className="text-zinc-600">—</span>;
          const h = Math.floor(m / 60);
          return <span className={`font-mono tabular-nums ${m >= 120 ? "text-amber-300" : "text-zinc-300"}`}>{h > 0 ? `${h}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`}</span>;
        },
      },
      {
        accessorKey: "detention_stops",
        header: "Detention (≥2h)",
        meta: { align: "right" },
        cell: ({ row }) => row.original.detention_stops > 0 ? <Badge variant="amber">{row.original.detention_stops}</Badge> : <span className="text-zinc-600">0</span>,
      },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter facility or broker…" emptyTitle="No completed stops in period" />;
}

export function ScorecardTable({ rows }: { rows: DriverScoreRow[] }) {
  const columns = React.useMemo<ColumnDef<DriverScoreRow>[]>(
    () => [
      {
        accessorKey: "full_name",
        header: "Driver / Owner",
        cell: ({ row }) => (
          <Link href={`/people/${row.original.person_id}`} className="font-medium text-blue-400 hover:underline">
            {row.original.full_name}
          </Link>
        ),
      },
      { accessorKey: "role", header: "Role", cell: ({ row }) => <Badge variant="neutral">{row.original.role}</Badge> },
      { accessorKey: "loads", header: "Loads", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.loads}</span> },
      { accessorKey: "revenue_cents", header: "Revenue", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums">{fmtUsd(row.original.revenue_cents)}</span> },
      { accessorKey: "loaded_miles", header: "Miles", meta: { align: "right" }, cell: ({ row }) => <span className="font-mono tabular-nums text-zinc-400">{Math.round(row.original.loaded_miles).toLocaleString()}</span> },
      {
        accessorKey: "on_time_pct",
        header: "On-Time %",
        meta: { align: "right" },
        cell: ({ row }) => {
          const v = row.original.on_time_pct;
          if (v == null) return <span className="text-zinc-600">—</span>;
          return <span className={`font-mono tabular-nums font-medium ${v < 85 ? "text-amber-400" : "text-emerald-400"}`}>{v.toFixed(0)}%</span>;
        },
      },
      {
        accessorKey: "avg_pod_hours",
        header: "POD speed",
        meta: { align: "right" },
        cell: ({ row }) => {
          const h = row.original.avg_pod_hours;
          if (h == null) return <span className="text-zinc-600">—</span>;
          return <span className={`font-mono tabular-nums ${h > 24 ? "text-amber-400" : "text-emerald-400"}`}>{h.toFixed(1)}h</span>;
        },
      },
      {
        accessorKey: "open_alerts",
        header: "Alerts",
        meta: { align: "right" },
        cell: ({ row }) => row.original.open_alerts > 0 ? <Badge variant="rose">{row.original.open_alerts}</Badge> : <span className="text-zinc-600">0</span>,
      },
    ],
    [],
  );
  return <DataTable columns={columns} data={rows} searchPlaceholder="Filter driver…" emptyTitle="No active drivers found" />;
}
