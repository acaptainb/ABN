"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { IconCamera, IconCheck, IconClock, IconAlertTriangle, IconTruck } from "@tabler/icons-react";
import { enqueueOutbox } from "./outbox";
import { shrinkImage } from "./DriverTools";

const REASON_OPTIONS = ["Traffic", "Weather", "Shipper wait", "DOT / inspection", "Breakdown"] as const;
const DEST_OPTIONS = ["Home", "Midwest", "Southeast", "Texas", "East Coast", "Anywhere"] as const;
const PROBLEM_OPTIONS = ["Tire", "Brakes", "Check engine", "Reefer", "Trailer", "Leak"] as const;

async function postCheckin(payload: Record<string, unknown>): Promise<{ ok: boolean; queued?: boolean; error?: string }> {
  const queueOffline = async () => {
    await enqueueOutbox({ kind: "checkin", payload, queuedAt: new Date().toISOString() });
    return { ok: true, queued: true };
  };
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return queueOffline();
  }
  try {
    const r = await fetch("/api/portal/checkin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) return { ok: true };
    if (r.status >= 500) return queueOffline();
    const j = await r.json().catch(() => ({}));
    return { ok: false, error: j.error ?? "Could not save update." };
  } catch {
    return queueOffline();
  }
}

function StatusNote({ msg, queued, err }: { msg: string | null; queued?: boolean; err?: string | null }) {
  if (err) return <div className="small neg mt-1">{err}</div>;
  if (!msg) return null;
  return <div className={`small mt-1 ${queued ? "text-amber-400" : "pos"}`}>{msg}</div>;
}

export function PickupCheckinCard({
  loadId,
  equipment,
  trailerNo,
  sealNumber,
  pieces,
  weightLbs,
  reeferTempF,
  trailerOptions,
}: {
  loadId: number;
  equipment: string | null;
  trailerNo: string | null;
  sealNumber: string | null;
  pieces: number | null;
  weightLbs: number | null;
  reeferTempF: number | null;
  trailerOptions: string[];
}) {
  const router = useRouter();
  const isReefer = /reefer|refrig|temp/i.test(equipment ?? "");
  const hasSaved = Boolean(trailerNo || sealNumber || pieces != null || reeferTempF != null);
  const [open, setOpen] = React.useState(!hasSaved);
  const [showReefer, setShowReefer] = React.useState(isReefer || reeferTempF != null);
  const [trailer, setTrailer] = React.useState(trailerNo ?? "");
  const [seal, setSeal] = React.useState(sealNumber ?? "");
  const [pcs, setPcs] = React.useState(pieces != null ? String(pieces) : "");
  const [wt, setWt] = React.useState(weightLbs != null ? String(weightLbs) : "");
  const [temp, setTemp] = React.useState(reeferTempF != null ? String(reeferTempF) : "");
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<{ msg: string | null; queued?: boolean; err?: string | null }>({ msg: null });

  if (!open && hasSaved) {
    return (
      <div className="rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 flex items-center justify-between gap-2 text-xs">
        <span className="text-zinc-300">
          <b className="text-emerald-400">Pickup info:</b>{" "}
          {[
            trailerNo ? `Trl ${trailerNo}` : null,
            sealNumber ? `Seal ${sealNumber}` : null,
            pieces != null ? `${pieces} pcs` : null,
            weightLbs != null ? `${weightLbs.toLocaleString()} lbs` : null,
            reeferTempF != null ? `${reeferTempF}°F` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <button type="button" className="small min-h-[34px]" onClick={() => setOpen(true)}>
          Edit
        </button>
      </div>
    );
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setRes({ msg: null });
    const r = await postCheckin({
      kind: "pickup",
      loadId,
      trailer: trailer.trim() || null,
      seal: seal.trim() || null,
      pieces: pcs.trim() ? Number(pcs) : null,
      weight: wt.trim() ? Number(wt) : null,
      reeferTemp: temp.trim() ? Number(temp) : null,
    });
    setBusy(false);
    if (!r.ok) {
      setRes({ msg: null, err: r.error ?? "Failed to save" });
      return;
    }
    setRes({
      msg: r.queued ? "Saved offline — will sync when signal returns." : "Pickup info saved ✓",
      queued: r.queued,
    });
    if (!r.queued) {
      setOpen(false);
      router.refresh();
    }
  };

  return (
    <form onSubmit={save} className="rounded-md border border-[#27272A] bg-[#09090B] p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <b className="text-sm text-zinc-100">At pickup · Trailer &amp; seal details</b>
        {hasSaved && (
          <button type="button" className="small" onClick={() => setOpen(false)}>
            Close
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="field">
          <label htmlFor="pu-trailer">Trailer #</label>
          <input
            id="pu-trailer"
            list="abn-trailer-list"
            value={trailer}
            onChange={(e) => setTrailer(e.target.value)}
            placeholder="e.g. 5301"
            className="min-h-[42px]"
          />
          {trailerOptions.length > 0 && (
            <datalist id="abn-trailer-list">
              {trailerOptions.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          )}
        </div>
        <div className="field">
          <label htmlFor="pu-seal">Seal #</label>
          <input
            id="pu-seal"
            value={seal}
            onChange={(e) => setSeal(e.target.value)}
            placeholder="e.g. 884120"
            className="min-h-[42px]"
          />
        </div>
        <div className="field">
          <label htmlFor="pu-pieces">Pieces / pallets</label>
          <input
            id="pu-pieces"
            type="number"
            inputMode="numeric"
            min={0}
            value={pcs}
            onChange={(e) => setPcs(e.target.value)}
            placeholder="24"
            className="min-h-[42px]"
          />
        </div>
        <div className="field">
          <label htmlFor="pu-weight">Weight (lbs)</label>
          <input
            id="pu-weight"
            type="number"
            inputMode="numeric"
            min={0}
            value={wt}
            onChange={(e) => setWt(e.target.value)}
            placeholder="42000"
            className="min-h-[42px]"
          />
        </div>
      </div>
      {showReefer ? (
        <div className="field">
          <label htmlFor="pu-temp">Reefer set temp (°F)</label>
          <input
            id="pu-temp"
            type="number"
            inputMode="numeric"
            step="1"
            value={temp}
            onChange={(e) => setTemp(e.target.value)}
            placeholder="-10 / 34"
            className="min-h-[42px]"
          />
        </div>
      ) : (
        <button type="button" className="small" onClick={() => setShowReefer(true)}>
          + Add reefer temperature
        </button>
      )}
      <button type="submit" className="primary big w-full justify-center" disabled={busy}>
        {busy ? "Saving…" : "Save pickup details"}
      </button>
      <StatusNote msg={res.msg} queued={res.queued} err={res.err} />
    </form>
  );
}

export function StopStageCard({
  loadId,
  stopId,
  stopKind,
  initialStage,
  initialDoor,
}: {
  loadId: number;
  stopId: number;
  stopKind: string;
  initialStage: string | null;
  initialDoor: string | null;
}) {
  const router = useRouter();
  const [stage, setStage] = React.useState<"waiting" | "loading">(
    initialStage === "loading" ? "loading" : "waiting",
  );
  const [door, setDoor] = React.useState(initialDoor ?? "");
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<{ msg: string | null; queued?: boolean; err?: string | null }>({ msg: null });

  const save = async (nextStage = stage) => {
    setBusy(true);
    setRes({ msg: null });
    const r = await postCheckin({
      kind: "check_call",
      loadId,
      stopId,
      stopStage: nextStage,
      dockDoor: door.trim() || null,
    });
    setBusy(false);
    if (!r.ok) {
      setRes({ msg: null, err: r.error ?? "Failed to update stop" });
      return;
    }
    setRes({
      msg: r.queued ? "Saved offline — will sync when signal returns." : "Stop status saved ✓",
      queued: r.queued,
    });
    if (!r.queued) router.refresh();
  };

  return (
    <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3 space-y-2.5">
      <div className="text-sm font-semibold text-zinc-100">At this stop</div>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setStage("waiting")}
          className={`min-h-[46px] justify-center font-medium ${
            stage === "waiting" ? "border-amber-400 bg-amber-500/15 text-amber-200" : "border-[#27272A] bg-[#111114] text-zinc-300"
          }`}
        >
          Waiting
        </button>
        <button
          type="button"
          onClick={() => setStage("loading")}
          className={`min-h-[46px] justify-center font-medium ${
            stage === "loading" ? "border-blue-400 bg-blue-500/15 text-blue-200" : "border-[#27272A] bg-[#111114] text-zinc-300"
          }`}
        >
          {stopKind === "delivery" ? "Unloading" : "Loading"}
        </button>
      </div>
      <div className="flex gap-2">
        <input
          value={door}
          onChange={(e) => setDoor(e.target.value)}
          placeholder="Dock door #"
          aria-label="Dock door #"
          className="min-h-[44px] flex-1"
        />
        <button type="button" className="primary min-h-[44px] px-4" disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Update"}
        </button>
      </div>
      <StatusNote msg={res.msg} queued={res.queued} err={res.err} />
    </div>
  );
}

const LATE_MINS = [15, 30, 60, 120] as const;

export function RoadStatusCard({ loadId }: { loadId: number }) {
  const router = useRouter();
  const [lateOpen, setLateOpen] = React.useState(false);
  const [lateMin, setLateMin] = React.useState<number>(30);
  const [reason, setReason] = React.useState<string>("Traffic");
  const [customReason, setCustomReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<{ msg: string | null; queued?: boolean; err?: string | null }>({ msg: null });

  const sendOnTime = async () => {
    setLateOpen(false);
    setBusy(true);
    setRes({ msg: null });
    const r = await postCheckin({ kind: "check_call", loadId, roadState: "on_time" });
    setBusy(false);
    if (!r.ok) {
      setRes({ msg: null, err: r.error ?? "Could not send status" });
      return;
    }
    setRes({
      msg: r.queued ? "Saved offline — will sync when signal returns." : "Marked On time ✓",
      queued: r.queued,
    });
    if (!r.queued) router.refresh();
  };

  const sendLate = async () => {
    setBusy(true);
    setRes({ msg: null });
    const why = customReason.trim() || reason;
    const r = await postCheckin({
      kind: "check_call",
      loadId,
      roadState: "late",
      lateMin,
      reason: why,
    });
    setBusy(false);
    if (!r.ok) {
      setRes({ msg: null, err: r.error ?? "Could not send update" });
      return;
    }
    setLateOpen(false);
    setRes({
      msg: r.queued ? "Saved offline — will sync when signal returns." : `+${lateMin}m ✓`,
      queued: r.queued,
    });
    if (!r.queued) router.refresh();
  };

  return (
    <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3 space-y-2.5">
      <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
        <IconClock size={16} /> On the road
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className="min-h-[48px] justify-center border-emerald-500/40 bg-emerald-500/10 text-emerald-300 font-semibold"
          disabled={busy}
          onClick={() => void sendOnTime()}
        >
          <IconCheck size={17} /> On time
        </button>
        <button
          type="button"
          className={`min-h-[48px] justify-center font-semibold ${
            lateOpen ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-amber-500/40 bg-amber-500/10 text-amber-300"
          }`}
          disabled={busy}
          onClick={() => setLateOpen((v) => !v)}
        >
          Running late
        </button>
      </div>
      {lateOpen && (
        <div className="space-y-2.5 pt-1 border-t border-[#27272A]">
          <div className="small muted">How late?</div>
          <div className="grid grid-cols-4 gap-1.5">
            {LATE_MINS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setLateMin(m)}
                className={`min-h-[40px] justify-center text-xs font-mono ${
                  lateMin === m ? "border-zinc-200 bg-[#F4F4F5] text-[#09090B] font-semibold" : "border-[#27272A] bg-[#111114]"
                }`}
              >
                {m >= 60 ? `+${m / 60}h` : `+${m}m`}
              </button>
            ))}
          </div>
          <div className="small muted">Why?</div>
          <div className="flex flex-wrap gap-1.5">
            {REASON_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setReason(r)}
                className={`min-h-[38px] text-xs ${
                  reason === r ? "border-zinc-200 bg-[#F4F4F5] text-[#09090B] font-semibold" : "border-[#27272A] bg-[#111114]"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            value={customReason}
            onChange={(e) => setCustomReason(e.target.value)}
            placeholder="Optional short note…"
            aria-label="Optional short note…"
            className="w-full min-h-[42px]"
          />
          <button type="button" className="primary big w-full justify-center" disabled={busy} onClick={() => void sendLate()}>
            {busy ? "Sending…" : "Send late update"}
          </button>
        </div>
      )}
      <StatusNote msg={res.msg} queued={res.queued} err={res.err} />
    </div>
  );
}

export function DeliveryWrapCard({
  loadId,
  lumperCents,
  onJumpToPaper,
}: {
  loadId: number;
  lumperCents: number | null;
  onJumpToPaper: (docType: "pod" | "lumper") => void;
}) {
  const router = useRouter();
  const [hasDamage, setHasDamage] = React.useState(false);
  const [damageNote, setDamageNote] = React.useState("");
  const [hasLumper, setHasLumper] = React.useState(lumperCents != null && lumperCents > 0);
  const [lumperDollars, setLumperDollars] = React.useState(
    lumperCents != null && lumperCents > 0 ? (lumperCents / 100).toFixed(2) : "",
  );
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<{ msg: string | null; queued?: boolean; err?: string | null }>({ msg: null });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const cents = hasLumper && lumperDollars.trim() ? Math.round(Number(lumperDollars) * 100) : null;
    if (hasLumper && (cents == null || !Number.isFinite(cents) || cents < 0)) {
      setRes({ msg: null, err: "Enter a valid lumper dollar amount." });
      return;
    }
    if (hasDamage && !damageNote.trim()) {
      setRes({ msg: null, err: "Briefly describe the damage or shortage." });
      return;
    }
    if (!hasDamage && !hasLumper) {
      setRes({ msg: "No damage or lumper to report ✓" });
      return;
    }
    setBusy(true);
    setRes({ msg: null });
    const r = await postCheckin({
      kind: "check_call",
      loadId,
      damageNote: hasDamage ? damageNote.trim() : null,
      lumperCents: cents,
    });
    setBusy(false);
    if (!r.ok) {
      setRes({ msg: null, err: r.error ?? "Could not save delivery update" });
      return;
    }
    setRes({
      msg: r.queued ? "Saved offline — will sync when signal returns." : "Delivery details sent ✓",
      queued: r.queued,
    });
    if (!r.queued) router.refresh();
  };

  return (
    <form onSubmit={save} className="rounded-md border border-[#27272A] bg-[#09090B] p-3 space-y-2.5">
      <div className="text-sm font-semibold text-zinc-100">At delivery · POD, damage &amp; lumper</div>
      <button type="button" className="primary big w-full justify-center" onClick={() => onJumpToPaper("pod")}>
        <IconCamera size={18} /> Take POD photo
      </button>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setHasDamage((v) => !v)}
          className={`min-h-[42px] justify-center text-xs font-medium ${
            hasDamage ? "border-rose-400 bg-rose-500/15 text-rose-200" : "border-[#27272A] bg-[#111114] text-zinc-300"
          }`}
        >
          {hasDamage ? "Damage / shortage ✓" : "Damage / shortage?"}
        </button>
        <button
          type="button"
          onClick={() => setHasLumper((v) => !v)}
          className={`min-h-[42px] justify-center text-xs font-medium ${
            hasLumper ? "border-amber-400 bg-amber-500/15 text-amber-200" : "border-[#27272A] bg-[#111114] text-zinc-300"
          }`}
        >
          {hasLumper ? "Lumper paid ✓" : "Lumper paid?"}
        </button>
      </div>
      {hasDamage && (
        <input
          value={damageNote}
          onChange={(e) => setDamageNote(e.target.value)}
          placeholder="What was damaged or short?"
          aria-label="What was damaged or short?"
          className="w-full min-h-[42px]"
        />
      )}
      {hasLumper && (
        <div className="flex flex-wrap gap-2">
          <input
            type="number"
            inputMode="decimal"
            step="0.01"
            min={0}
            value={lumperDollars}
            onChange={(e) => setLumperDollars(e.target.value)}
            placeholder="Lumper $ amount"
            aria-label="Lumper $ amount"
            className="min-h-[42px] flex-1 min-w-[130px]"
          />
          <button type="button" className="btn min-h-[42px]" onClick={() => onJumpToPaper("lumper")}>
            <IconCamera size={15} /> Receipt photo
          </button>
        </div>
      )}
      {(hasDamage || hasLumper) && (
        <button type="submit" className="primary big w-full justify-center" disabled={busy}>
          {busy ? "Saving…" : "Send delivery details"}
        </button>
      )}
      <StatusNote msg={res.msg} queued={res.queued} err={res.err} />
    </form>
  );
}

const HOURS_CHIPS = [11, 8, 5, 2, 0] as const;

export function EmptyStatusCard({
  readyForLoad,
  hosHoursLeft,
  preferredNextArea,
}: {
  readyForLoad: boolean | null;
  hosHoursLeft: number | null;
  preferredNextArea: string | null;
}) {
  const router = useRouter();
  const [ready, setReady] = React.useState<boolean>(readyForLoad ?? true);
  const [hours, setHours] = React.useState<string>(hosHoursLeft != null ? String(hosHoursLeft) : "11");
  const [area, setArea] = React.useState<string>(preferredNextArea ?? "");
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<{ msg: string | null; queued?: boolean; err?: string | null }>({ msg: null });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setRes({ msg: null });
    const r = await postCheckin({
      kind: "empty",
      ready,
      hoursLeft: hours.trim() ? Number(hours) : null,
      nextArea: area.trim() || null,
    });
    setBusy(false);
    if (!r.ok) {
      setRes({ msg: null, err: r.error ?? "Could not save availability" });
      return;
    }
    setRes({
      msg: r.queued ? "Saved offline — will sync when signal returns." : "Availability sent to dispatch ✓",
      queued: r.queued,
    });
    if (!r.queued) router.refresh();
  };

  return (
    <form onSubmit={save} className="panel space-y-3">
      <h2>When empty · Next load check-in</h2>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setReady(true)}
          className={`min-h-[48px] justify-center font-semibold ${
            ready ? "border-emerald-400 bg-emerald-500/15 text-emerald-200" : "border-[#27272A] bg-[#09090B] text-zinc-300"
          }`}
        >
          Ready for next load
        </button>
        <button
          type="button"
          onClick={() => setReady(false)}
          className={`min-h-[48px] justify-center font-semibold ${
            !ready ? "border-amber-400 bg-amber-500/15 text-amber-200" : "border-[#27272A] bg-[#09090B] text-zinc-300"
          }`}
        >
          Need reset / rest
        </button>
      </div>
      <div className="space-y-1.5">
        <div className="small muted">Hours left (HOS)</div>
        <div className="grid grid-cols-5 gap-1.5">
          {HOURS_CHIPS.map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => setHours(String(h))}
              className={`min-h-[40px] justify-center font-mono text-xs ${
                hours === String(h) ? "border-zinc-200 bg-[#F4F4F5] text-[#09090B] font-semibold" : "border-[#27272A] bg-[#09090B]"
              }`}
            >
              {h}h
            </button>
          ))}
        </div>
        <input
          type="number"
          inputMode="decimal"
          step="0.5"
          min={0}
          max={70}
          value={hours}
          onChange={(e) => setHours(e.target.value)}
          placeholder="Or type hours left"
          aria-label="Hours left (HOS)"
          className="w-full min-h-[42px]"
        />
      </div>
      <div className="space-y-1.5">
        <div className="small muted">Where do you want to go next?</div>
        <div className="flex flex-wrap gap-1.5">
          {DEST_OPTIONS.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setArea(d)}
              className={`min-h-[38px] text-xs ${
                area === d ? "border-zinc-200 bg-[#F4F4F5] text-[#09090B] font-semibold" : "border-[#27272A] bg-[#09090B]"
              }`}
            >
              {d}
            </button>
          ))}
        </div>
        <input
          value={area}
          onChange={(e) => setArea(e.target.value)}
          placeholder="City, state or region"
          aria-label="Where do you want to go next?"
          className="w-full min-h-[42px]"
        />
      </div>
      <button type="submit" className="primary big w-full justify-center" disabled={busy}>
        {busy ? "Sending…" : "Send availability"}
      </button>
      <StatusNote msg={res.msg} queued={res.queued} err={res.err} />
    </form>
  );
}

export function DailyTruckCard({
  truckId,
  truckUnit,
  lastOdometer,
  odometerAt,
  today,
}: {
  truckId: number | null;
  truckUnit: string | null;
  lastOdometer: number | null;
  odometerAt: string | null;
  today: string;
}) {
  const router = useRouter();
  const doneToday = odometerAt === today;
  const [open, setOpen] = React.useState(!doneToday);
  const [odo, setOdo] = React.useState(lastOdometer != null ? String(Math.round(lastOdometer)) : "");
  const [problemOpen, setProblemOpen] = React.useState(false);
  const [problemTitle, setProblemTitle] = React.useState("");
  const [problemNotes, setProblemNotes] = React.useState("");
  const [photoFile, setPhotoFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<{ msg: string | null; queued?: boolean; err?: string | null }>({ msg: null });

  if (!truckId || !truckUnit) return null;

  if (!open && doneToday) {
    return (
      <div className="panel flex items-center justify-between gap-2" style={{ padding: "10px 12px" }}>
        <span className="small text-zinc-300">
          <b className="text-emerald-400">Daily truck check done</b> · Truck {truckUnit}
          {lastOdometer != null ? ` · ${Math.round(lastOdometer).toLocaleString()} mi` : ""}
        </span>
        <button type="button" className="small min-h-[36px]" onClick={() => setOpen(true)}>
          Report problem / edit
        </button>
      </div>
    );
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setRes({ msg: null });

    let documentId: number | null = null;
    if (problemOpen && photoFile) {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setBusy(false);
        setRes({ msg: null, err: "Truck problem photo needs signal to upload." });
        return;
      }
      const blob = await shrinkImage(photoFile);
      const fd = new FormData();
      fd.set("category", "truck");
      fd.set("truck_id", String(truckId));
      fd.set("doc_type", "other");
      fd.append("file", blob, photoFile.name.replace(/\.[^.]+$/, "") + ".jpg");
      const up = await fetch("/api/portal/upload", { method: "POST", body: fd });
      const upJson = await up.json().catch(() => ({}));
      if (!up.ok) {
        setBusy(false);
        setRes({ msg: null, err: upJson.error ?? "Photo upload failed" });
        return;
      }
      documentId = upJson.documentIds?.[0] ?? null;
    }

    const r = await postCheckin({
      kind: "daily",
      odometer: odo.trim() ? Number(odo) : null,
      problemTitle: problemOpen ? problemTitle.trim() || null : null,
      problemNotes: problemOpen ? problemNotes.trim() || null : null,
      documentId,
    });
    setBusy(false);
    if (!r.ok) {
      setRes({ msg: null, err: r.error ?? "Could not save daily update" });
      return;
    }
    setProblemOpen(false);
    setProblemTitle("");
    setProblemNotes("");
    setPhotoFile(null);
    setRes({
      msg: r.queued ? "Saved offline — will sync when signal returns." : `Truck ${truckUnit} ✓`,
      queued: r.queued,
    });
    if (!r.queued) {
      setOpen(false);
      router.refresh();
    }
  };

  return (
    <form onSubmit={save} className="panel space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5">
          <IconTruck size={17} /> Daily update · Truck {truckUnit}
        </h2>
        {doneToday && (
          <button type="button" className="small" onClick={() => setOpen(false)}>
            Hide
          </button>
        )}
      </div>
      <div className="flex gap-2">
        <input
          type="number"
          inputMode="numeric"
          min={1}
          value={odo}
          onChange={(e) => setOdo(e.target.value)}
          placeholder="Current odometer"
          aria-label="Current odometer"
          className="min-h-[44px] flex-1"
        />
        {!problemOpen && (
          <button type="submit" className="primary min-h-[44px] px-4" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => setProblemOpen((v) => !v)}
        className={`w-full justify-center min-h-[42px] text-xs font-medium ${
          problemOpen ? "border-amber-400 bg-amber-500/15 text-amber-200" : "border-[#27272A] bg-[#09090B] text-zinc-300"
        }`}
      >
        <IconAlertTriangle size={15} /> {problemOpen ? "Cancel truck problem" : "Report a truck problem"}
      </button>
      {problemOpen && (
        <div className="space-y-2 pt-1 border-t border-[#27272A]">
          <div className="flex flex-wrap gap-1.5">
            {PROBLEM_OPTIONS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setProblemTitle(p)}
                className={`min-h-[38px] text-xs ${
                  problemTitle === p ? "border-zinc-200 bg-[#F4F4F5] text-[#09090B] font-semibold" : "border-[#27272A] bg-[#09090B]"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          <input
            value={problemTitle}
            onChange={(e) => setProblemTitle(e.target.value)}
            placeholder="Short problem summary"
            aria-label="Short problem summary"
            className="w-full min-h-[42px]"
            required={problemOpen}
          />
          <textarea
            value={problemNotes}
            onChange={(e) => setProblemNotes(e.target.value)}
            placeholder="Any details for the shop…"
            aria-label="Any details for the shop…"
            rows={2}
          />
          <label className="btn big w-full justify-center">
            <IconCamera size={17} /> {photoFile ? photoFile.name : "Add photo of problem"}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <button type="submit" className="primary big w-full justify-center" disabled={busy}>
            {busy ? "Sending…" : "Send truck problem to shop"}
          </button>
        </div>
      )}
      <StatusNote msg={res.msg} queued={res.queued} err={res.err} />
    </form>
  );
}
