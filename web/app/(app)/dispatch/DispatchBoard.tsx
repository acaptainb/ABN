"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { NEXT, PROGRESS, STATUS_LABEL, type LoadStatus } from "@/lib/dispatch";
import { ArrowUpRight } from "lucide-react";
import { allowAndAssignLoad, checkAssignmentAction, dragAssignTruck, quickAssignTruck, setLoadStatus } from "./actions";

export type SerializedCard = {
  id: number;
  batch_id: number | null;
  load_number: string | null;
  trip_id: string | null;
  dispatch_status: LoadStatus;
  customer: string | null;
  revenue_cents: number;
  unit_no: string | null;
  truck_id: number | null;
  driver: string | null;
  first_city: string | null;
  first_state: string | null;
  first_appt: string | null;
  last_city: string | null;
  last_state: string | null;
  last_appt: string | null;
  late_stops: number;
  next_appt: string | null;
  next_kind: string | null;
  next_city: string | null;
};

export type DispatchTruckRow = {
  truck_id: number;
  unit_no: string;
  status: string;
  drivers: string | null;
  load_number: string | null;
  active_load_id: number | null;
  driver_id?: number | null;
};

const usd = (c: number) =>
  (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const fmtDt = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        timeZone: "America/Chicago",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "no appt";
const fmtTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString("en-US", {
        timeZone: "America/Chicago",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";

function statusBadgeVariant(s: LoadStatus): "emerald" | "amber" | "rose" | "sky" | "neutral" {
  if (s === "delivered" || s === "completed") return "emerald";
  if (s === "on_hold" || s === "cancelled") return "rose";
  if (s === "at_pickup" || s === "at_delivery") return "amber";
  if (s === "in_transit" || s === "picked_up" || s === "dispatched" || s === "assigned") return "sky";
  return "neutral";
}

function CardButton({
  c,
  compact,
  onOpen,
  draggable,
  onDragStart,
  onDragEnd,
}: {
  c: SerializedCard;
  compact?: boolean;
  onOpen: () => void;
  draggable?: boolean;
  onDragStart?: React.DragEventHandler<HTMLButtonElement>;
  onDragEnd?: React.DragEventHandler<HTMLButtonElement>;
}) {
  const pct = PROGRESS[c.dispatch_status] * 100;
  return (
    <button
      type="button"
      onClick={onOpen}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      title={draggable ? "Click to open details, or drag onto an available truck to assign" : undefined}
      className={`block w-full text-left rounded-md border border-[#27272A] bg-[#09090B] p-3 text-zinc-100 transition-colors hover:border-zinc-700 hover:bg-[#18181B] ${draggable ? "cursor-grab active:cursor-grabbing" : ""}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-xs font-semibold text-zinc-100">#{c.load_number ?? c.trip_id}</span>
          <Badge variant={statusBadgeVariant(c.dispatch_status)}>{STATUS_LABEL[c.dispatch_status]}</Badge>
        </span>
        <span className="font-mono text-xs font-medium tabular-nums text-zinc-200">{usd(c.revenue_cents)}</span>
      </div>
      <div className="mt-2 flex items-start justify-between gap-2 text-xs">
        <div className="min-w-0">
          <div className="font-medium text-zinc-200 truncate">
            {c.first_city ?? "—"}
            {c.first_state ? `, ${c.first_state}` : ""}
          </div>
          <div className="font-mono text-[11px] tabular-nums text-zinc-500">{fmtDt(c.first_appt)}</div>
        </div>
        <div className="min-w-0 text-right">
          <div className="font-medium text-zinc-200 truncate">
            {c.last_city ?? "—"}
            {c.last_state ? `, ${c.last_state}` : ""}
          </div>
          <div className="font-mono text-[11px] tabular-nums text-zinc-500">{fmtDt(c.last_appt)}</div>
        </div>
      </div>
      {!compact && (
        <>
          <div className="mt-2.5 h-1 w-full overflow-hidden rounded-sm bg-[#18181B]">
            <div className="h-full bg-blue-500" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span className="truncate font-mono">
              {c.unit_no ? `TRK ${c.unit_no}` : "no truck"} · {c.driver ?? "no driver"}
            </span>
            {c.late_stops ? (
              <span className="font-medium text-rose-400">{c.late_stops} late</span>
            ) : c.next_appt ? (
              <span className="font-mono tabular-nums text-zinc-500">
                next: {c.next_kind} {c.next_city} {fmtTime(c.next_appt)}
              </span>
            ) : null}
          </div>
        </>
      )}
      {c.customer && <div className="mt-1 truncate text-[11px] text-zinc-500">{c.customer}</div>}
    </button>
  );
}

export function DispatchBoard({
  active,
  unassigned,
  attention,
  avail,
  allTrucks = [],
  drivers = [],
  canEdit = false,
  isOwner = false,
  shopCount,
  outCount,
}: {
  active: SerializedCard[];
  unassigned: SerializedCard[];
  attention: SerializedCard[];
  avail: DispatchTruckRow[];
  allTrucks?: DispatchTruckRow[];
  drivers?: { id: number; full_name: string }[];
  canEdit?: boolean;
  isOwner?: boolean;
  shopCount: number;
  outCount: number;
}) {
  const router = useRouter();
  const [selectedLoad, setSelectedLoad] = React.useState<SerializedCard | null>(null);
  const [assignTruckId, setAssignTruckId] = React.useState<string>("");
  const [assignDriverId, setAssignDriverId] = React.useState<string>("");
  const [assignCheck, setAssignCheck] = React.useState<{ blockers: string[]; warnings: string[] } | null>(null);
  const [allowReason, setAllowReason] = React.useState("");
  const [draggingLoadId, setDraggingLoadId] = React.useState<number | null>(null);
  const [dragOverTruckId, setDragOverTruckId] = React.useState<number | null>(null);
  const [dragBanner, setDragBanner] = React.useState<{ kind: "ok" | "error"; text: string } | null>(null);

  React.useEffect(() => {
    if (!selectedLoad || (!assignTruckId && !assignDriverId)) {
      return;
    }
    const t = setTimeout(async () => {
      const res = await checkAssignmentAction({
        truckId: assignTruckId ? Number(assignTruckId) : null,
        personId: assignDriverId ? Number(assignDriverId) : null,
        pickupDate: selectedLoad.first_appt ? selectedLoad.first_appt.slice(0, 10) : null,
        deliveryDate: selectedLoad.last_appt ? selectedLoad.last_appt.slice(0, 10) : null,
        loadId: selectedLoad.id,
      });
      setAssignCheck(res);
    }, 200);
    return () => clearTimeout(t);
  }, [selectedLoad, assignTruckId, assignDriverId]);

  const effectiveAssignCheck = selectedLoad && (assignTruckId || assignDriverId) ? assignCheck : null;

  function openLoad(c: SerializedCard, overrideTruck?: DispatchTruckRow) {
    setSelectedLoad(c);
    const tid = overrideTruck ? overrideTruck.truck_id : c.truck_id;
    setAssignTruckId(tid ? String(tid) : "");
    const tMatch = overrideTruck ?? allTrucks.find((t) => t.truck_id === c.truck_id);
    setAssignDriverId(tMatch?.driver_id ? String(tMatch.driver_id) : "");
    setAllowReason("");
  }

  async function handleTruckDrop(t: DispatchTruckRow, e: React.DragEvent) {
    e.preventDefault();
    setDragOverTruckId(null);
    const raw = e.dataTransfer.getData("text/plain");
    const lid = Number(raw) || draggingLoadId;
    setDraggingLoadId(null);
    if (!lid || !canEdit) return;
    const card = [...unassigned, ...active].find((c) => c.id === lid);
    const res = await dragAssignTruck(lid, t.truck_id);
    if (res.ok) {
      setDragBanner({ kind: "ok", text: `Assigned #${card?.load_number ?? card?.trip_id ?? lid} to TRK ${t.unit_no}.` });
      router.refresh();
    } else {
      setDragBanner({ kind: "error", text: res.error ?? "Could not assign truck." });
      if (card && res.blocked) {
        openLoad(card, t);
      }
    }
  }

  return (
    <>
      {dragBanner && (
        <div
          className={dragBanner.kind === "ok" ? "success" : "error"}
          style={{ marginBottom: 12, display: "flex", justifyContent: "space-between", alignItems: "center" }}
        >
          <span>{dragBanner.text}</span>
          <button type="button" className="small" onClick={() => setDragBanner(null)}>Dismiss</button>
        </div>
      )}
      <div className="grid ops3 dispatch3">
        <div className="panel">
          <div className="panel-head">
            <h2>Available trucks</h2>
            <Badge variant="emerald">{avail.length}</Badge>
          </div>
          {canEdit && unassigned.length > 0 && avail.length > 0 && (
            <>
              <p className="muted small hidden lg:block" style={{ marginBottom: 8 }}>Tip: drag a load card onto a truck below to assign it.</p>
              <p className="muted small lg:hidden" style={{ marginBottom: 8 }}>Tap a load card to view or assign.</p>
            </>
          )}
          {avail.length === 0 ? (
            <p className="muted small">No trucks free right now.</p>
          ) : (
            <div className="stack" style={{ gap: 6 }}>
              {avail.map((t) => {
                const isOver = dragOverTruckId === t.truck_id;
                return (
                  <Link
                    key={t.truck_id}
                    href={`/trucks/${t.truck_id}`}
                    onDragOver={(e) => {
                      if (!canEdit) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (!isOver) setDragOverTruckId(t.truck_id);
                    }}
                    onDragLeave={() => {
                      if (isOver) setDragOverTruckId(null);
                    }}
                    onDrop={(e) => handleTruckDrop(t, e)}
                    className={`flex items-center justify-between rounded-md border px-3 py-2 text-zinc-100 transition-colors ${
                      isOver
                        ? "border-emerald-400 bg-emerald-950/30"
                        : draggingLoadId && canEdit
                          ? "border-dashed border-emerald-700/70 bg-[#09090B] hover:border-emerald-500"
                          : "border-[#27272A] bg-[#09090B] hover:border-zinc-700 hover:bg-[#18181B]"
                    }`}
                  >
                    <span className="flex items-center gap-2 font-mono text-xs font-semibold">
                      <span className="h-2 w-2 rounded-full bg-emerald-400" />
                      {t.unit_no}
                    </span>
                    <span className="text-xs text-zinc-400">
                      {isOver ? <span className="text-emerald-300 font-medium">Drop to assign</span> : (t.drivers ?? <span className="text-rose-400">no driver</span>)}
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
          {shopCount + outCount > 0 && (
            <p className="mt-3 font-mono text-xs text-zinc-500">
              {shopCount} in shop · {outCount} out of service
            </p>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Active loads</h2>
            <Badge variant="emerald">{active.length} live</Badge>
          </div>
          {active.length === 0 ? (
            <div className="empty">
              <b>No active loads</b>Create a load and assign a truck to see it here.
            </div>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {active.map((c) => (
                <CardButton key={c.id} c={c} onOpen={() => openLoad(c)} />
              ))}
            </div>
          )}
        </div>

        <div className="stack">
          <div className="panel">
            <div className="panel-head">
              <h2>Needs a truck</h2>
              <Badge variant="sky">{unassigned.length}</Badge>
            </div>
            {unassigned.length === 0 ? (
              <p className="muted small">Every load has a truck.</p>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                {unassigned.map((c) => (
                  <CardButton
                    key={c.id}
                    c={c}
                    compact
                    onOpen={() => openLoad(c)}
                    draggable={canEdit && c.batch_id == null}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/plain", String(c.id));
                      e.dataTransfer.effectAllowed = "move";
                      setDraggingLoadId(c.id);
                    }}
                    onDragEnd={() => {
                      setDraggingLoadId(null);
                      setDragOverTruckId(null);
                    }}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="panel">
            <div className="panel-head">
              <h2>Needs attention</h2>
              <Badge variant="rose">{attention.length}</Badge>
            </div>
            {attention.length === 0 ? (
              <p className="muted small">Nothing late, on hold or waiting to be completed.</p>
            ) : (
              <div className="stack" style={{ gap: 6 }}>
                {attention.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => openLoad(c)}
                    className="block w-full text-left rounded-md border border-[#27272A] bg-[#09090B] px-2.5 py-2 text-xs text-zinc-200 hover:border-zinc-700 hover:bg-[#18181B]"
                  >
                    <span className="font-mono font-semibold text-zinc-100">#{c.load_number ?? c.trip_id}</span> ·{" "}
                    {c.late_stops ? (
                      <span className="text-rose-400">{c.late_stops} stop(s) late</span>
                    ) : c.dispatch_status === "on_hold" ? (
                      <span className="text-amber-400">on hold</span>
                    ) : (
                      <span className="text-emerald-400">delivered — paperwork &amp; complete</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <Sheet open={Boolean(selectedLoad)} onOpenChange={(o) => !o && setSelectedLoad(null)}>
        <SheetContent>
          {selectedLoad && (
            <>
              <SheetHeader>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <div>
                    <SheetTitle className="font-mono">
                      Load #{selectedLoad.load_number ?? selectedLoad.trip_id}
                    </SheetTitle>
                    <SheetDescription>{selectedLoad.customer ?? "Broker / Customer"}</SheetDescription>
                  </div>
                  <Link
                    href={`/dispatch/loads/${selectedLoad.id}`}
                    className="inline-flex items-center gap-1 rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
                  >
                    Open full load <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </SheetHeader>
              <SheetBody>
                <div className="flex items-center justify-between rounded-md border border-[#27272A] bg-[#111114] p-3">
                  <Badge variant={statusBadgeVariant(selectedLoad.dispatch_status)}>
                    {STATUS_LABEL[selectedLoad.dispatch_status]}
                  </Badge>
                  <span className="font-mono text-base font-semibold tabular-nums text-zinc-100">
                    {usd(selectedLoad.revenue_cents)}
                  </span>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2.5 text-xs">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">Route &amp; Appointments</div>
                  <div className="flex justify-between">
                    <div>
                      <div className="text-zinc-400">Origin</div>
                      <div className="font-medium text-zinc-100">
                        {selectedLoad.first_city ?? "—"}
                        {selectedLoad.first_state ? `, ${selectedLoad.first_state}` : ""}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums text-zinc-400">
                      {fmtDt(selectedLoad.first_appt)}
                    </div>
                  </div>
                  <div className="border-t border-[#27272A] pt-2.5 flex justify-between">
                    <div>
                      <div className="text-zinc-400">Destination</div>
                      <div className="font-medium text-zinc-100">
                        {selectedLoad.last_city ?? "—"}
                        {selectedLoad.last_state ? `, ${selectedLoad.last_state}` : ""}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums text-zinc-400">
                      {fmtDt(selectedLoad.last_appt)}
                    </div>
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2 text-xs">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">Assignment</div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Truck</span>
                    {selectedLoad.truck_id ? (
                      <Link href={`/trucks/${selectedLoad.truck_id}`} className="font-mono font-semibold text-blue-400">
                        {selectedLoad.unit_no}
                      </Link>
                    ) : (
                      <span className="text-rose-400">Unassigned</span>
                    )}
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-400">Driver</span>
                    <span className="text-zinc-200">{selectedLoad.driver ?? "Unassigned"}</span>
                  </div>
                  {selectedLoad.late_stops > 0 && (
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Schedule Risk</span>
                      <Badge variant="rose">{selectedLoad.late_stops} stop(s) late</Badge>
                    </div>
                  )}
                </div>

                {canEdit && allTrucks.length > 0 && selectedLoad.batch_id == null && (
                  <form action={quickAssignTruck} className="rounded-md border border-[#27272A] bg-[#111114] p-3 space-y-2.5 text-xs">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">Quick Assign</div>
                    <input type="hidden" name="load_id" value={selectedLoad.id} />
                    <div className="space-y-1">
                      <label className="text-[11px] text-zinc-400">Truck</label>
                      <select
                        name="truck_id"
                        value={assignTruckId}
                        onChange={(e) => {
                          setAssignTruckId(e.target.value);
                          const t = allTrucks.find((x) => String(x.truck_id) === e.target.value);
                          if (t?.driver_id) setAssignDriverId(String(t.driver_id));
                        }}
                        className="w-full"
                      >
                        <option value="">Unassigned</option>
                        {allTrucks.map((t) => (
                          <option key={t.truck_id} value={t.truck_id}>
                            {t.unit_no}{t.drivers ? ` · ${t.drivers}` : ""} ({t.status.replace(/_/g, " ")})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-zinc-400">Driver</label>
                      <select
                        name="person_id"
                        value={assignDriverId}
                        onChange={(e) => setAssignDriverId(e.target.value)}
                        className="w-full"
                      >
                        <option value="">Unassigned</option>
                        {drivers.map((dr) => (
                          <option key={dr.id} value={dr.id}>{dr.full_name}</option>
                        ))}
                      </select>
                    </div>
                    {effectiveAssignCheck && (effectiveAssignCheck.blockers.length > 0 || effectiveAssignCheck.warnings.length > 0) && (
                      <div className="space-y-1 rounded border border-zinc-800 bg-zinc-950 p-2">
                        {effectiveAssignCheck.blockers.map((b) => (
                          <div key={b} className="text-[11px] text-rose-400">✕ {b}</div>
                        ))}
                        {effectiveAssignCheck.warnings.map((w) => (
                          <div key={w} className="text-[11px] text-amber-400">! {w}</div>
                        ))}
                      </div>
                    )}
                    {effectiveAssignCheck && effectiveAssignCheck.blockers.length > 0 && isOwner ? (
                      <div className="space-y-1.5">
                        <input type="hidden" name="redirect_to" value="/dispatch" />
                        <input
                          name="reason"
                          value={allowReason}
                          onChange={(e) => setAllowReason(e.target.value)}
                          placeholder="Reason to allow anyway (5+ chars)…"
                          className="w-full"
                        />
                        <button
                          formAction={allowAndAssignLoad}
                          disabled={allowReason.trim().length < 5}
                          className="danger w-full justify-center"
                        >
                          Allow anyway &amp; save
                        </button>
                      </div>
                    ) : (
                      <button className="primary w-full justify-center">Save assignment</button>
                    )}
                  </form>
                )}

                <div className="flex gap-2">
                  {canEdit && NEXT[selectedLoad.dispatch_status] && (
                    <form action={setLoadStatus.bind(null, selectedLoad.id)} className="flex-1">
                      <input type="hidden" name="status" value={NEXT[selectedLoad.dispatch_status]} />
                      <input type="hidden" name="redirect_to" value="/dispatch" />
                      <button className="w-full rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500">
                        Advance → {STATUS_LABEL[NEXT[selectedLoad.dispatch_status]!]}
                      </button>
                    </form>
                  )}
                  <Link
                    href={`/dispatch/loads/${selectedLoad.id}`}
                    className="flex-1 text-center rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-[#09090B] hover:bg-zinc-200"
                  >
                    Open Stops, Docs &amp; Tracking
                  </Link>
                </div>
              </SheetBody>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
