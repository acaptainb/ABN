"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { saveBankSplits, type SplitInput } from "./actions";
import { Plus, Trash2 } from "lucide-react";

export type ExpenseSplitPart = {
  id: number;
  amount_cents: number;
  category_id: number | null;
  entity_id: number | null;
  truck_id: number | null;
  note: string | null;
};

export type ExpenseTxRow = {
  id: number;
  posted_date: string;
  description: string;
  payee: string | null;
  amount_cents: number;
  account_name: string;
  category: string | null;
  unit_no: string | null;
  short_name: string | null;
  entity_id: number | null;
  is_personal: boolean;
  categorized_by: string | null;
  splits: ExpenseSplitPart[];
};

type Opt = { id: number; name: string };

const fmtExact = (c: number) =>
  (c < 0 ? "−" : "") +
  Math.abs(c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

type DraftPart = { amount: string; category_id: string; entity_id: string; truck_id: string; note: string };

function parseDollarCents(raw: string, sign: number): number | null {
  const clean = raw.replace(/[$,\s]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(clean)) return null;
  const neg = clean.startsWith("-");
  const abs = neg ? clean.slice(1) : clean;
  const [w, f = ""] = abs.split(".");
  const mag = Number(w) * 100 + Number((f + "00").slice(0, 2));
  if (mag === 0) return 0;
  return sign < 0 ? -mag : mag;
}

export function ExpensesTable({
  rows,
  categories,
  entities,
  trucks,
  canEdit,
}: {
  rows: ExpenseTxRow[];
  categories: Opt[];
  entities: Opt[];
  trucks: Opt[];
  canEdit: boolean;
}) {
  const [selected, setSelected] = React.useState<ExpenseTxRow | null>(null);
  const [drafts, setDrafts] = React.useState<DraftPart[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const router = useRouter();

  const openDrawer = (tx: ExpenseTxRow) => {
    setSelected(tx);
    setErr(null);
    if (tx.splits.length > 0) {
      setDrafts(
        tx.splits.map((s) => ({
          amount: (Math.abs(s.amount_cents) / 100).toFixed(2),
          category_id: s.category_id ? String(s.category_id) : "",
          entity_id: s.entity_id ? String(s.entity_id) : tx.entity_id ? String(tx.entity_id) : "",
          truck_id: s.truck_id ? String(s.truck_id) : "",
          note: s.note ?? "",
        })),
      );
    } else {
      const half = Math.floor(Math.abs(tx.amount_cents) / 2);
      const rest = Math.abs(tx.amount_cents) - half;
      setDrafts([
        { amount: (half / 100).toFixed(2), category_id: "", entity_id: tx.entity_id ? String(tx.entity_id) : "", truck_id: "", note: "" },
        { amount: (rest / 100).toFixed(2), category_id: "", entity_id: tx.entity_id ? String(tx.entity_id) : "", truck_id: "", note: "" },
      ]);
    }
  };

  const sign = selected ? (selected.amount_cents < 0 ? -1 : 1) : -1;
  const allocatedCents = drafts.reduce((sum, d) => sum + (parseDollarCents(d.amount, sign) ?? 0), 0);
  const remainingCents = selected ? selected.amount_cents - allocatedCents : 0;

  const onSaveSplits = async () => {
    if (!selected) return;
    setErr(null);
    const parts: SplitInput[] = [];
    for (const d of drafts) {
      const c = parseDollarCents(d.amount, sign);
      if (c == null || c === 0) {
        setErr("Each split line needs a valid non-zero dollar amount.");
        return;
      }
      if (!d.category_id) {
        setErr("Choose a category for every split line.");
        return;
      }
      parts.push({
        amount_cents: c,
        category_id: Number(d.category_id),
        entity_id: d.entity_id ? Number(d.entity_id) : null,
        truck_id: d.truck_id ? Number(d.truck_id) : null,
        note: d.note.trim() || null,
      });
    }
    setBusy(true);
    const res = await saveBankSplits(selected.id, parts);
    setBusy(false);
    if (res.error) {
      setErr(res.error);
      return;
    }
    setSelected(null);
    router.refresh();
  };

  const onClearSplits = async () => {
    if (!selected) return;
    setBusy(true);
    const res = await saveBankSplits(selected.id, []);
    setBusy(false);
    if (res.error) setErr(res.error);
    else {
      setSelected(null);
      router.refresh();
    }
  };

  const columns = React.useMemo<ColumnDef<ExpenseTxRow>[]>(
    () => [
      {
        accessorKey: "posted_date",
        header: "Date",
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums text-zinc-400">{row.original.posted_date?.slice(0, 10)}</span>,
      },
      {
        accessorKey: "description",
        header: "Description",
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <span className="text-zinc-100">{row.original.description}</span>
            {row.original.is_personal && <Badge variant="amber">personal</Badge>}
            {row.original.splits.length > 0 && <Badge variant="sky">{row.original.splits.length} splits</Badge>}
          </div>
        ),
      },
      {
        accessorKey: "account_name",
        header: "Account",
        cell: ({ row }) => <span className="text-xs text-zinc-400">{row.original.account_name}</span>,
      },
      {
        accessorKey: "category",
        header: "Category",
        cell: ({ row }) =>
          row.original.splits.length > 0 ? (
            <span className="text-xs text-sky-400">Split ({row.original.splits.length} lines)</span>
          ) : row.original.category ? (
            <span className="text-zinc-200">
              {row.original.category}{" "}
              {row.original.categorized_by === "rule" && <span className="text-[11px] text-zinc-500">(rule)</span>}
            </span>
          ) : (
            <Badge variant="rose">uncategorized</Badge>
          ),
      },
      {
        accessorKey: "unit_no",
        header: "Truck",
        cell: ({ row }) => <span className="font-mono text-xs text-zinc-300">{row.original.unit_no ?? "—"}</span>,
      },
      {
        accessorKey: "short_name",
        header: "Co.",
        cell: ({ row }) => <span className="text-xs text-zinc-400">{row.original.short_name ?? "—"}</span>,
      },
      {
        accessorKey: "amount_cents",
        header: "Amount",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className={`font-mono tabular-nums ${row.original.amount_cents >= 0 ? "text-emerald-400" : "text-zinc-100"}`}>
            {fmtExact(row.original.amount_cents)}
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
        searchPlaceholder="Filter transactions…"
        onRowClick={openDrawer}
        emptyTitle="No bank or card transactions this month"
        emptySubtitle="Import statements on the Imports page."
        toolbarExtra={<span>Click row to split across trucks/LLCs</span>}
      />

      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="max-w-[600px]">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="truncate">{selected.description}</SheetTitle>
                <SheetDescription>
                  {selected.posted_date.slice(0, 10)} · {selected.account_name} · Total{" "}
                  <span className="font-mono text-zinc-200">{fmtExact(selected.amount_cents)}</span>
                </SheetDescription>
              </SheetHeader>
              <SheetBody>
                <div className="flex items-center justify-between rounded-md border border-[#27272A] bg-[#111114] p-3 text-xs">
                  <span className="text-zinc-400">Remaining to allocate</span>
                  <span
                    className={`font-mono text-sm font-semibold tabular-nums ${
                      remainingCents === 0 ? "text-emerald-400" : "text-amber-400"
                    }`}
                  >
                    {fmtExact(remainingCents)}
                  </span>
                </div>

                {err && <div className="error small">{err}</div>}

                <div className="space-y-2.5">
                  {drafts.map((d, i) => (
                    <div key={i} className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-zinc-400">Split #{i + 1}</span>
                        {canEdit && drafts.length > 2 && (
                          <button
                            type="button"
                            className="small danger"
                            onClick={() => setDrafts((xs) => xs.filter((_, j) => j !== i))}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="field">
                          <label>Amount ($)</label>
                          <input
                            inputMode="decimal"
                            value={d.amount}
                            onChange={(e) => setDrafts((xs) => xs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
                            disabled={!canEdit}
                          />
                        </div>
                        <div className="field">
                          <label>Category</label>
                          <select
                            value={d.category_id}
                            onChange={(e) => setDrafts((xs) => xs.map((x, j) => (j === i ? { ...x, category_id: e.target.value } : x)))}
                            disabled={!canEdit}
                          >
                            <option value="">Choose…</option>
                            {categories.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="field">
                          <label>Company (LLC)</label>
                          <select
                            value={d.entity_id}
                            onChange={(e) => setDrafts((xs) => xs.map((x, j) => (j === i ? { ...x, entity_id: e.target.value } : x)))}
                            disabled={!canEdit}
                          >
                            <option value="">Default</option>
                            {entities.map((en) => (
                              <option key={en.id} value={en.id}>
                                {en.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="field">
                          <label>Truck</label>
                          <select
                            value={d.truck_id}
                            onChange={(e) => setDrafts((xs) => xs.map((x, j) => (j === i ? { ...x, truck_id: e.target.value } : x)))}
                            disabled={!canEdit}
                          >
                            <option value="">Overhead / none</option>
                            {trucks.map((tr) => (
                              <option key={tr.id} value={tr.id}>
                                {tr.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="field">
                        <label>Note</label>
                        <input
                          value={d.note}
                          placeholder="e.g. Truck 104 share, Intercompany Transfer…"
                          onChange={(e) => setDrafts((xs) => xs.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))}
                          disabled={!canEdit}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="small"
                      onClick={() =>
                        setDrafts((xs) => [
                          ...xs,
                          { amount: "0.00", category_id: "", entity_id: selected.entity_id ? String(selected.entity_id) : "", truck_id: "", note: "" },
                        ])
                      }
                    >
                      <Plus className="h-3.5 w-3.5" /> Add split line
                    </button>
                    <span className="flex-1" />
                    {selected.splits.length > 0 && (
                      <button type="button" className="small danger" disabled={busy} onClick={() => void onClearSplits()}>
                        Unsplit
                      </button>
                    )}
                    <button
                      type="button"
                      className="primary small"
                      disabled={busy || remainingCents !== 0}
                      onClick={() => void onSaveSplits()}
                    >
                      {busy ? "Saving…" : "Save splits"}
                    </button>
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
