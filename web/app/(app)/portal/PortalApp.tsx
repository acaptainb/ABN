"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  IconTruck,
  IconCamera,
  IconMapPin,
  IconCash,
  IconDots,
  IconDeviceMobile,
  IconLogout,
  IconUser,
  IconExternalLink,
} from "@tabler/icons-react";
import { date, dateTime, moneyExact, timeOnly } from "@/lib/format";
import { STATUS_LABEL, type LoadStatus } from "@/lib/dispatch";
import { confirmAnnouncement } from "@/app/(app)/announcements/actions";
import { TelegramPairCard, type TelegramLinkRow } from "@/components/TelegramPairCard";
import { OutboxBanner, StopButtons, UploadPaper } from "./DriverTools";
import { DaysOff, type MyDaysOff } from "./DaysOff";
import { AccidentReport } from "./AccidentReport";
import {
  DailyTruckCard,
  DeliveryWrapCard,
  EmptyStatusCard,
  PickupCheckinCard,
  RoadStatusCard,
  StopStageCard,
} from "./DriverCheckins";
import {
  GPS_SHARING_STORAGE_KEY,
  LocationTrackingCard,
  SharingLocationBanner,
  useDriverLocationSharing,
} from "./DriverLocation";
import { driverNote } from "./actions";
import { clearPortalSnapshot, loadPortalSnapshot, savePortalSnapshot } from "./outbox";

export type PortalLoad = {
  id: number;
  ref: string;
  dispatch_status: string;
  pu_date: string;
  unit_no: string | null;
  equipment: string | null;
  commodity: string | null;
  weight_lbs: number | null;
  trailer_no: string | null;
  seal_number: string | null;
  pieces: number | null;
  reefer_temp_f: number | null;
  lumper_cents: number | null;
  instructions: string | null;
  reference_numbers: string | null;
  origin_city: string | null;
  origin_state: string | null;
  dest_city: string | null;
  dest_state: string | null;
  loaded_miles: number | null;
};

export type PortalStop = {
  id: number;
  load_id: number;
  seq: number;
  kind: string;
  facility: string | null;
  address: string | null;
  city: string;
  state: string;
  zip: string | null;
  appt_start: string | null;
  appt_end: string | null;
  arrived_at: string | null;
  departed_at: string | null;
  dock_door: string | null;
  stop_stage: string | null;
  notes: string | null;
  result: string | null;
  late_min: number | null;
};

export type PortalDoc = { id: number; load_id: number; doc_type: string; created_at: string };
export type PortalEvent = { load_id: number; ts: string; body: string | null; to_status: string | null; source: string };
export type PortalRecent = {
  id: number;
  ref: string;
  pu_date: string;
  dest_city: string | null;
  dest_state: string | null;
  dispatch_status: string;
  pod: boolean;
};
export type PortalSettlement = {
  id: number;
  period_start: string;
  period_end: string;
  net_cents: number;
  status: string;
  paid_at: string | null;
};
export type PortalLedger = { ts: string; type: string; amount_cents: number; note: string | null };
export type PortalAnnouncement = {
  id: number;
  title: string;
  body: string;
  needs_confirm: boolean;
  sent_at: string;
  sent_by: string | null;
  confirmed_at: string | null;
};

export type PortalData = {
  personId: number;
  firstName: string;
  today: string;
  officePhone: string | null;
  assignedTruckId: number | null;
  assignedTruckUnit: string | null;
  assignedTruckOdometer: number | null;
  assignedTruckOdometerAt: string | null;
  lastEldGpsAt: string | null;
  lastPhoneGpsAt: string | null;
  trailerOptions: string[];
  readyForLoad: boolean | null;
  hosHoursLeft: number | null;
  preferredNextArea: string | null;
  loads: PortalLoad[];
  stops: PortalStop[];
  docs: PortalDoc[];
  events: PortalEvent[];
  recent: PortalRecent[];
  settlements: PortalSettlement[];
  ledger: PortalLedger[];
  balance: number;
  daysOff: MyDaysOff[];
  announcements: PortalAnnouncement[];
  telegramLinks: TelegramLinkRow[];
};

type Tab = "load" | "papers" | "tracking" | "pay" | "more";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const mapUrl = (s: PortalStop) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    [s.facility, s.address, s.city, s.state, s.zip].filter(Boolean).join(", "),
  )}`;

function subscribeOnline(cb: () => void) {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

function InstallGuide({
  canPrompt,
  isStandalone,
  isIos,
  onInstall,
}: {
  canPrompt: boolean;
  isStandalone: boolean;
  isIos: boolean;
  onInstall: () => void;
}) {
  return (
    <div className="panel space-y-2.5">
      <div className="panel-head mb-0">
        <h2 className="flex items-center gap-2">
          <IconDeviceMobile size={17} /> Add ABN Driver to Home Screen
        </h2>
        {isStandalone && <span className="badge ok">Installed</span>}
      </div>
      {isStandalone ? (
        <p className="small muted">Running as an installed app. Your last loaded trip stays available if signal drops.</p>
      ) : (
        <>
          <p className="small muted">Install on your phone so it opens full screen straight to your load, even with weak signal.</p>
          {canPrompt && (
            <button type="button" className="primary big w-full justify-center" onClick={onInstall}>
              Install ABN Driver app
            </button>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <div className={`rounded-md border p-3 space-y-1.5 ${isIos ? "border-blue-500/50 bg-[#09090B]" : "border-[#27272A] bg-[#09090B]"}`}>
              <div className="font-semibold text-zinc-100">iPhone (Safari)</div>
              <ol className="space-y-1 text-zinc-400 pl-4 list-decimal">
                <li>Open this page in Safari.</li>
                <li>Tap Share (square with up arrow) at the bottom.</li>
                <li>Tap Add to Home Screen, then Add.</li>
              </ol>
            </div>
            <div className={`rounded-md border p-3 space-y-1.5 ${!isIos ? "border-blue-500/50 bg-[#09090B]" : "border-[#27272A] bg-[#09090B]"}`}>
              <div className="font-semibold text-zinc-100">Android (Chrome)</div>
              <ol className="space-y-1 text-zinc-400 pl-4 list-decimal">
                <li>Tap ⋮ in the top right corner.</li>
                <li>Tap Add to Home screen (or Install app).</li>
                <li>Tap Install to confirm.</li>
              </ol>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function PortalApp({
  initialData,
  logoutAction,
}: {
  initialData: PortalData;
  logoutAction: () => Promise<void>;
}) {
  const router = useRouter();
  const online = React.useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );

  const [tab, setTab] = React.useState<Tab>("load");
  const [data, setData] = React.useState<PortalData>(initialData);
  const [snapshotAt, setSnapshotAt] = React.useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = React.useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = React.useState(false);
  const [isIos, setIsIos] = React.useState(false);
  const [bannerDismissed, setBannerDismissed] = React.useState(true);
  const [paperLoadId, setPaperLoadId] = React.useState<number | null>(
    () => initialData.loads[0]?.id ?? initialData.recent.find((r) => !r.pod)?.id ?? initialData.recent[0]?.id ?? null,
  );
  const [paperDocType, setPaperDocType] = React.useState<string>("bol");
  const [notePending, startNote] = React.useTransition();
  const [noteMsg, setNoteMsg] = React.useState<string | null>(null);
  const [confirmingId, setConfirmingId] = React.useState<number | null>(null);
  const [gpsSharing, setGpsSharing] = React.useState(false);

  // Restore saved location sharing agreement
  React.useEffect(() => {
    try {
      if (localStorage.getItem(GPS_SHARING_STORAGE_KEY) === "1") setGpsSharing(true);
    } catch {}
  }, []);

  const chooseGpsSharing = (next: boolean) => {
    setGpsSharing(next);
    try {
      if (next) localStorage.setItem(GPS_SHARING_STORAGE_KEY, "1");
      else localStorage.removeItem(GPS_SHARING_STORAGE_KEY);
    } catch {}
  };

  const gpsState = useDriverLocationSharing({
    enabled: gpsSharing,
    initialPhoneSeenAt: data.lastPhoneGpsAt,
  });

  // Sync live server props when online and cache last-load snapshot in IndexedDB.
  React.useEffect(() => {
    setData(initialData);
    void savePortalSnapshot(initialData.personId, initialData);
  }, [initialData]);

  // If loaded offline, check IndexedDB for a fresher snapshot than the SW-cached HTML.
  React.useEffect(() => {
    if (online) {
      setSnapshotAt(null);
      return;
    }
    void loadPortalSnapshot<PortalData>(initialData.personId).then((snap) => {
      if (snap?.data) {
        setData(snap.data);
        setSnapshotAt(snap.savedAt);
      }
    });
  }, [online, initialData.personId]);

  // Register Service Worker for offline shell + push notifications and detect install state.
  React.useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      Boolean((navigator as { standalone?: boolean }).standalone);
    setIsStandalone(standalone);
    setIsIos(/iPhone|iPad|iPod/i.test(navigator.userAgent));
    try {
      setBannerDismissed(localStorage.getItem("abn_driver_install_dismissed") === "1");
    } catch {
      setBannerDismissed(false);
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsStandalone(true);
      setInstallPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const triggerInstall = async () => {
    if (!installPrompt) {
      setTab("more");
      return;
    }
    await installPrompt.prompt();
    const res = await installPrompt.userChoice.catch(() => ({ outcome: "dismissed" as const }));
    if (res.outcome === "accepted") {
      setIsStandalone(true);
      setInstallPrompt(null);
    }
  };

  const dismissBanner = () => {
    setBannerDismissed(true);
    try {
      localStorage.setItem("abn_driver_install_dismissed", "1");
    } catch {}
  };

  const current = data.loads.find((l) => l.dispatch_status !== "assigned") ?? data.loads[0] ?? null;
  const upcoming = data.loads.filter((l) => l !== current);
  const stopsOf = (id: number) => data.stops.filter((s) => s.load_id === id);
  const nextStop = current ? stopsOf(current.id).find((s) => !s.departed_at) : undefined;
  const missingPod = data.recent.filter((r) => !r.pod);
  const unconfirmedAnnouncements = data.announcements.filter((a) => a.needs_confirm && !a.confirmed_at);

  const paperOptions = React.useMemo(() => {
    const seen = new Set<number>();
    const out: { id: number; label: string }[] = [];
    for (const l of data.loads) {
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      out.push({ id: l.id, label: `${l.ref} (active · ${l.dest_city ?? "Load"})` });
    }
    for (const r of data.recent) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({ id: r.id, label: `${r.ref} (${r.pod ? "POD sent" : "needs POD"})` });
    }
    return out;
  }, [data.loads, data.recent]);

  const activePaperLoadId =
    paperOptions.find((o) => o.id === paperLoadId)?.id ?? paperOptions[0]?.id ?? null;

  const jumpToPapers = (loadId: number, docType = "pod") => {
    setPaperLoadId(loadId);
    setPaperDocType(docType);
    setTab("papers");
  };

  const handleConfirmAnnouncement = async (id: number) => {
    setConfirmingId(id);
    try {
      await confirmAnnouncement(id);
      router.refresh();
    } finally {
      setConfirmingId(null);
    }
  };

  const handleSignOut = async () => {
    chooseGpsSharing(false);
    await clearPortalSnapshot();
    if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: "CLEAR_PORTAL_CACHE" });
    }
    await logoutAction();
  };

  const stopKindUpper = (k: string) =>
    k === "pickup" ? "PICKUP" : k === "delivery" ? "DELIVERY" : "STOP";

  return (
    <div className="portal">
      {/* Compact top app bar inside /portal */}
      <div className="topbar" style={{ marginBottom: 10 }}>
        <div>
          <h1>Hi, {data.firstName}</h1>
          <div className="small muted">
            {current
              ? `Load ${current.ref}${current.unit_no ? ` · Truck ${current.unit_no}` : ""}`
              : data.assignedTruckUnit
                ? `Truck ${data.assignedTruckUnit} · No active load`
                : "ABN Driver"}
          </div>
        </div>
        {!isStandalone && bannerDismissed && (
          <button
            type="button"
            className="btn small min-h-[38px]"
            onClick={() => (installPrompt ? void triggerInstall() : setTab("more"))}
          >
            <IconDeviceMobile size={15} /> Install app
          </button>
        )}
      </div>

      {gpsSharing && (
        <SharingLocationBanner
          lastSeenAt={gpsState.lastSeenAt}
          queuedCount={gpsState.queuedGpsCount}
          onOpenTracking={() => setTab("tracking")}
          onStop={() => chooseGpsSharing(false)}
        />
      )}

      <OutboxBanner />

      {!online && snapshotAt && (
        <div className="notice small" style={{ marginBottom: 12 }}>
          Offline snapshot from {dateTime(snapshotAt)}. Changes will queue and sync when back online.
        </div>
      )}

      {tab === "load" && (
        <>
          {!isStandalone && !bannerDismissed && (
            <div className="panel flex items-center justify-between gap-2.5" style={{ padding: "10px 12px" }}>
              <div className="small">
                <b>Add ABN Driver to Home Screen</b>
                <div className="muted">Opens straight to your load, even without signal.</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  className="primary small min-h-[38px]"
                  onClick={() => (installPrompt ? void triggerInstall() : setTab("more"))}
                >
                  {installPrompt ? "Install" : "How"}
                </button>
                <button type="button" className="small min-h-[38px]" onClick={dismissBanner} aria-label="Dismiss install tip">
                  ✕
                </button>
              </div>
            </div>
          )}

          {unconfirmedAnnouncements.length > 0 && (
            <div className="panel border-blue-500/40">
              <h2>From the office</h2>
              <div className="stack mt" style={{ gap: 10 }}>
                {unconfirmedAnnouncements.map((a) => (
                  <article key={a.id} className="portal-stop next">
                    <b>{a.title}</b>
                    <div className="small faint">
                      {a.sent_by ?? "Office"} · {dateTime(a.sent_at)}
                    </div>
                    <p style={{ whiteSpace: "pre-wrap", margin: "6px 0 0", overflowWrap: "anywhere" }}>{a.body}</p>
                    <button
                      type="button"
                      className="primary big w-full justify-center mt"
                      disabled={!online || confirmingId === a.id}
                      onClick={() => void handleConfirmAnnouncement(a.id)}
                    >
                      {confirmingId === a.id ? "Saving…" : "I read this"}
                    </button>
                  </article>
                ))}
              </div>
            </div>
          )}

          {missingPod.length > 0 && (
            <div className="panel border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
              <div className="small">
                <b className="text-amber-400">POD missing:</b>{" "}
                {missingPod.slice(0, 3).map((r) => r.ref).join(", ")}
                {missingPod.length > 3 ? ` (+${missingPod.length - 3} more)` : ""}
              </div>
              <button
                type="button"
                className="primary small min-h-[42px] px-3"
                onClick={() => jumpToPapers(missingPod[0].id, "pod")}
              >
                Upload POD →
              </button>
            </div>
          )}

          {!current ? (
            <>
              <div className="panel empty">
                <b>No active load right now</b>
                When dispatch assigns a load to you, it shows up here.
              </div>
              <EmptyStatusCard
                readyForLoad={data.readyForLoad}
                hosHoursLeft={data.hosHoursLeft}
                preferredNextArea={data.preferredNextArea}
              />
            </>
          ) : (
            <div className="panel">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2 style={{ margin: 0 }}>Load {current.ref}</h2>
                <span className="badge info">{STATUS_LABEL[current.dispatch_status as LoadStatus] ?? current.dispatch_status}</span>
              </div>
              <div className="small muted mt-1">
                {current.unit_no ? `Truck ${current.unit_no} · ` : ""}
                {[
                  current.equipment,
                  current.commodity,
                  current.weight_lbs ? `${current.weight_lbs.toLocaleString()} lbs` : null,
                  current.loaded_miles ? `${current.loaded_miles} mi` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              {current.reference_numbers && (
                <div className="small mt">
                  Refs: <span className="mono">{current.reference_numbers}</span>
                </div>
              )}
              {current.instructions && (
                <div className="notice small mt">
                  <b>Instructions:</b> {current.instructions}
                </div>
              )}

              <div className="stack mt" style={{ gap: 10 }}>
                {stopsOf(current.id).map((s) => (
                  <div key={s.id} className={`portal-stop ${s === nextStop ? "next" : ""} ${s.departed_at ? "done" : ""}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="small faint">
                          {s.seq}. {stopKindUpper(s.kind)}
                        </div>
                        <b>{s.facility ?? `${s.city}, ${s.state}`}</b>
                        <div className="small">
                          {[s.address, `${s.city}, ${s.state} ${s.zip ?? ""}`.trim()].filter(Boolean).join(" · ")}
                        </div>
                        <div className="small muted">
                          Appt:{" "}
                          {s.appt_start
                            ? `${dateTime(s.appt_start)}${s.appt_end ? ` – ${timeOnly(s.appt_end)}` : ""} CT`
                            : "—"}
                        </div>
                        {s.notes && <div className="small muted">{s.notes}</div>}
                        {s.arrived_at && (
                          <div className="small">
                            Arrived {dateTime(s.arrived_at)}
                            {s.result === "late"
                              ? ` · ${s.late_min} min late`
                              : s.result
                                ? " · on time"
                                : ""}
                            {s.departed_at ? ` · left ${timeOnly(s.departed_at)}` : ""}
                            {s.stop_stage ? ` · ${s.stop_stage}` : ""}
                            {s.dock_door ? ` · Door ${s.dock_door}` : ""}
                          </div>
                        )}
                      </div>
                      <a
                        className="btn shrink-0 min-h-[44px] px-3"
                        href={mapUrl(s)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <IconMapPin size={16} /> Map
                      </a>
                    </div>
                    {s === nextStop && (
                      <div className="mt space-y-2.5">
                        <StopButtons
                          stopId={s.id}
                          arrived={Boolean(s.arrived_at)}
                          departed={Boolean(s.departed_at)}
                        />
                        {s.arrived_at && !s.departed_at && (
                          <StopStageCard
                            loadId={current.id}
                            stopId={s.id}
                            stopKind={s.kind}
                            initialStage={s.stop_stage}
                            initialDoor={s.dock_door}
                          />
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="stack mt" style={{ gap: 10 }}>
                {(nextStop?.kind === "pickup" ||
                  current.dispatch_status === "at_pickup" ||
                  current.dispatch_status === "dispatched" ||
                  Boolean(current.trailer_no || current.seal_number || current.pieces != null || current.reefer_temp_f != null)) && (
                  <PickupCheckinCard
                    loadId={current.id}
                    equipment={current.equipment}
                    trailerNo={current.trailer_no}
                    sealNumber={current.seal_number}
                    pieces={current.pieces}
                    weightLbs={current.weight_lbs}
                    reeferTempF={current.reefer_temp_f}
                    trailerOptions={data.trailerOptions}
                  />
                )}

                {!(nextStop?.arrived_at && !nextStop?.departed_at) &&
                  ["dispatched", "in_transit", "picked_up"].includes(current.dispatch_status) && (
                    <RoadStatusCard loadId={current.id} />
                  )}

                {nextStop?.kind === "delivery" &&
                  (Boolean(nextStop.arrived_at) || current.dispatch_status === "at_delivery") && (
                    <DeliveryWrapCard
                      loadId={current.id}
                      lumperCents={current.lumper_cents}
                      onJumpToPaper={(docType) => jumpToPapers(current.id, docType)}
                    />
                  )}
              </div>

              <div className="mt flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn big justify-center"
                  onClick={() => jumpToPapers(current.id, nextStop?.kind === "delivery" ? "pod" : "bol")}
                >
                  <IconCamera size={18} /> Upload paperwork
                </button>
              </div>

              <h3 className="mt">Message office</h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!online) {
                    setNoteMsg("Messaging needs a cellular/Wi-Fi signal.");
                    return;
                  }
                  const form = e.currentTarget;
                  const fd = new FormData(form);
                  setNoteMsg(null);
                  startNote(async () => {
                    await driverNote(current.id, fd);
                    form.reset();
                    setNoteMsg("Sent to dispatch ✓");
                    router.refresh();
                  });
                }}
                className="row mt-1"
              >
                <input
                  name="body"
                  placeholder="Running 20 min late, wrong dock, lumper…"
                  aria-label="Message office"
                  className="min-h-[46px]"
                  style={{ flex: 1 }}
                />
                <button className="primary min-h-[46px] px-4" disabled={notePending}>
                  {notePending ? "Sending…" : "Send"}
                </button>
              </form>
              {noteMsg && <div className="small muted mt-1">{noteMsg}</div>}
              {data.events.length > 0 && (
                <ul className="small muted mt" style={{ paddingLeft: 16 }}>
                  {data.events.map((e, i) => (
                    <li key={i}>
                      {dateTime(e.ts)} ·{" "}
                      {e.body ?? (e.to_status ? (STATUS_LABEL[e.to_status as LoadStatus] ?? e.to_status) : "")}
                      {e.source === "driver" ? " (you)" : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <DailyTruckCard
            truckId={data.assignedTruckId}
            truckUnit={data.assignedTruckUnit}
            lastOdometer={data.assignedTruckOdometer}
            odometerAt={data.assignedTruckOdometerAt}
            today={data.today}
          />

          {upcoming.length > 0 && (
            <div className="panel">
              <h2>Next loads</h2>
              {upcoming.map((l) => (
                <div key={l.id} className="small" style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                  <b>{l.ref}</b> · Pickup {date(l.pu_date)} · {l.origin_city}, {l.origin_state} → {l.dest_city},{" "}
                  {l.dest_state}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {tab === "papers" && (
        <>
          <div className="panel space-y-3">
            <h2>Upload paperwork</h2>
            {paperOptions.length === 0 ? (
              <p className="small muted">No active or recent loads available for paperwork upload.</p>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="portal-paper-load">Load</label>
                  <select
                    id="portal-paper-load"
                    className="min-h-[44px]"
                    value={activePaperLoadId ?? ""}
                    onChange={(e) => setPaperLoadId(Number(e.target.value))}
                  >
                    {paperOptions.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                {activePaperLoadId != null && (
                  <UploadPaper loadId={activePaperLoadId} defaultType={paperDocType} />
                )}
                {activePaperLoadId != null && data.docs.filter((x) => x.load_id === activePaperLoadId).length > 0 && (
                  <div className="small muted">
                    Sent:{" "}
                    {data.docs
                      .filter((x) => x.load_id === activePaperLoadId)
                      .map((x) => (
                        <a
                          key={x.id}
                          href={`/api/documents/${x.id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 mr-3"
                        >
                          {x.doc_type.toUpperCase()} <IconExternalLink size={12} />
                        </a>
                      ))}
                  </div>
                )}
              </>
            )}
          </div>

          {data.recent.length > 0 && (
            <div className="panel">
              <h2>Recent loads &amp; PODs</h2>
              <div className="stack mt" style={{ gap: 8 }}>
                {data.recent.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between gap-2 py-2 border-b border-[#27272A] last:border-b-0"
                  >
                    <div className="small min-w-0">
                      <b>{r.ref}</b> · {date(r.pu_date)} → {r.dest_city}, {r.dest_state}
                    </div>
                    {r.pod ? (
                      <span className="badge ok shrink-0">POD sent</span>
                    ) : (
                      <button
                        type="button"
                        className="small primary shrink-0 min-h-[38px]"
                        onClick={() => jumpToPapers(r.id, "pod")}
                      >
                        Upload POD
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {tab === "tracking" && (
        <div className="panel space-y-3">
          <div className="panel-head mb-0">
            <h2>Tracking</h2>
            <span className={`badge ${online ? "info" : "warn"}`}>
              {online ? "Online" : "Offline"}
            </span>
          </div>
          <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3 space-y-1 text-sm">
            <div className="small muted">Assigned truck</div>
            <div className="font-mono font-semibold text-zinc-100">
              {data.assignedTruckUnit ? `Truck ${data.assignedTruckUnit}` : "No truck assigned"}
            </div>
            {current && (
              <div className="small muted">
                Active load: <span className="font-mono text-zinc-200">{current.ref}</span>
              </div>
            )}
          </div>
          <LocationTrackingCard
            sharing={gpsSharing}
            hasTruck={Boolean(data.assignedTruckUnit || current?.unit_no)}
            lastPhoneAt={gpsState.lastSeenAt}
            lastEldAt={data.lastEldGpsAt}
            wakeLocked={gpsState.wakeLocked}
            error={gpsState.error}
            queuedCount={gpsState.queuedGpsCount}
            onToggle={chooseGpsSharing}
          />
          {current && stopsOf(current.id).some((s) => s.arrived_at) && (
            <div className="space-y-1.5">
              <h3>This load&apos;s stop stamps</h3>
              {stopsOf(current.id)
                .filter((s) => s.arrived_at)
                .map((s) => (
                  <div key={s.id} className="small rounded border border-[#27272A] bg-[#09090B] px-3 py-2">
                    <b>
                      {s.seq}. {s.city}, {s.state}
                    </b>
                    <div className="muted">
                      Arrived {dateTime(s.arrived_at)}
                      {s.departed_at ? ` · left ${dateTime(s.departed_at)}` : ""}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {tab === "pay" && (
        <div className="panel">
          <h2>My pay</h2>
          {data.settlements.length === 0 ? (
            <p className="small muted mt">Settlements appear here after the office approves them.</p>
          ) : (
            <div className="table-wrap mt">
              <table>
                <tbody>
                  {data.settlements.map((s) => (
                    <tr key={s.id}>
                      <td className="small">
                        {date(s.period_start)} – {date(s.period_end)}
                      </td>
                      <td className="num">
                        <b>{moneyExact(s.net_cents)}</b>
                      </td>
                      <td className="small">
                        {s.status === "paid" ? (
                          <span className="badge ok">paid</span>
                        ) : (
                          <span className="badge">approved</span>
                        )}
                      </td>
                      <td className="num">
                        <a className="btn small min-h-[38px]" href={`/statement/${s.id}`} target="_blank" rel="noreferrer">
                          Statement
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(data.ledger.length > 0 || data.balance !== 0) && (
            <>
              <h3 className="mt">Advances and deposits</h3>
              <div className="small">
                Balance: <b>{moneyExact(data.balance)}</b>
              </div>
              <div className="table-wrap mt">
                <table>
                  <tbody>
                    {data.ledger.map((x, i) => (
                      <tr key={i}>
                        <td className="small">{date(x.ts)}</td>
                        <td className="small">
                          {x.type.replace(/_/g, " ")}
                          {x.note ? ` · ${x.note}` : ""}
                        </td>
                        <td className="num small">{moneyExact(x.amount_cents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {tab === "more" && (
        <>
          <InstallGuide
            canPrompt={Boolean(installPrompt)}
            isStandalone={isStandalone}
            isIos={isIos}
            onInstall={() => void triggerInstall()}
          />

          {data.announcements.length > 0 && (
            <div className="panel">
              <h2>From the office</h2>
              <div className="stack mt" style={{ gap: 10 }}>
                {data.announcements.map((a) => {
                  const waiting = a.needs_confirm && !a.confirmed_at;
                  return (
                    <article key={a.id} className={`portal-stop ${waiting ? "next" : ""}`}>
                      <b>{a.title}</b>
                      <div className="small faint">
                        {a.sent_by ?? "Office"} · {dateTime(a.sent_at)}
                      </div>
                      <p style={{ whiteSpace: "pre-wrap", margin: "6px 0 0", overflowWrap: "anywhere" }}>{a.body}</p>
                      {waiting ? (
                        <button
                          type="button"
                          className="primary big w-full justify-center mt"
                          disabled={!online || confirmingId === a.id}
                          onClick={() => void handleConfirmAnnouncement(a.id)}
                        >
                          {confirmingId === a.id ? "Saving…" : "I read this"}
                        </button>
                      ) : (
                        a.confirmed_at && (
                          <div className="small pos" style={{ marginTop: 6 }}>
                            Confirmed {dateTime(a.confirmed_at)}
                          </div>
                        )
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          <DaysOff items={data.daysOff} today={data.today} />

          <TelegramPairCard links={data.telegramLinks} />

          <AccidentReport officePhone={data.officePhone} />

          <div className="panel flex flex-wrap gap-2">
            <Link href="/account" className="btn big justify-center">
              <IconUser size={18} /> Account &amp; password
            </Link>
            <button type="button" className="btn big danger justify-center" onClick={() => void handleSignOut()}>
              <IconLogout size={18} /> Sign out
            </button>
          </div>
        </>
      )}

      {/* Fixed 5-tab mobile navigation bar */}
      <nav className="portal-tabs" aria-label="Driver app tabs">
        <div className="portal-tabs-inner">
          <button
            type="button"
            className={`portal-tab ${tab === "load" ? "on" : ""}`}
            aria-current={tab === "load" ? "page" : undefined}
            onClick={() => setTab("load")}
          >
            <IconTruck size={20} stroke={1.75} />
            <span>Load</span>
            {unconfirmedAnnouncements.length > 0 && <span className="tab-dot" aria-label="Unread notice" />}
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "papers" ? "on" : ""}`}
            aria-current={tab === "papers" ? "page" : undefined}
            onClick={() => setTab("papers")}
          >
            <IconCamera size={20} stroke={1.75} />
            <span>Papers</span>
            {missingPod.length > 0 && <span className="tab-dot" aria-label="Missing POD" />}
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "tracking" ? "on" : ""}`}
            aria-current={tab === "tracking" ? "page" : undefined}
            onClick={() => setTab("tracking")}
          >
            <IconMapPin size={20} stroke={1.75} />
            <span>Tracking</span>
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "pay" ? "on" : ""}`}
            aria-current={tab === "pay" ? "page" : undefined}
            onClick={() => setTab("pay")}
          >
            <IconCash size={20} stroke={1.75} />
            <span>Pay</span>
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "more" ? "on" : ""}`}
            aria-current={tab === "more" ? "page" : undefined}
            onClick={() => setTab("more")}
          >
            <IconDots size={20} stroke={1.75} />
            <span>More</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
