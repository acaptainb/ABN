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
import { pt, STATUS_TG, type PortalLang } from "./i18n";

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

function statusLabel(status: string, lang: PortalLang): string {
  if (lang === "tg" && STATUS_TG[status]) return STATUS_TG[status];
  return STATUS_LABEL[status as LoadStatus] ?? status;
}

function InstallGuide({
  canPrompt,
  isStandalone,
  isIos,
  onInstall,
  lang,
}: {
  canPrompt: boolean;
  isStandalone: boolean;
  isIos: boolean;
  onInstall: () => void;
  lang: PortalLang;
}) {
  return (
    <div className="panel space-y-2.5">
      <div className="panel-head mb-0">
        <h2 className="flex items-center gap-2">
          <IconDeviceMobile size={17} /> {pt("addHomeTitle", lang)}
        </h2>
        {isStandalone && <span className="badge ok">{pt("installedBadge", lang)}</span>}
      </div>
      {isStandalone ? (
        <p className="small muted">{pt("installedNote", lang)}</p>
      ) : (
        <>
          <p className="small muted">{pt("installIntro", lang)}</p>
          {canPrompt && (
            <button type="button" className="primary big w-full justify-center" onClick={onInstall}>
              {pt("installBigBtn", lang)}
            </button>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <div className={`rounded-md border p-3 space-y-1.5 ${isIos ? "border-blue-500/50 bg-[#09090B]" : "border-[#27272A] bg-[#09090B]"}`}>
              <div className="font-semibold text-zinc-100">{pt("iosTitle", lang)}</div>
              <ol className="space-y-1 text-zinc-400 pl-4 list-decimal">
                <li>{pt("iosStep1", lang)}</li>
                <li>{pt("iosStep2", lang)}</li>
                <li>{pt("iosStep3", lang)}</li>
              </ol>
            </div>
            <div className={`rounded-md border p-3 space-y-1.5 ${!isIos ? "border-blue-500/50 bg-[#09090B]" : "border-[#27272A] bg-[#09090B]"}`}>
              <div className="font-semibold text-zinc-100">{pt("androidTitle", lang)}</div>
              <ol className="space-y-1 text-zinc-400 pl-4 list-decimal">
                <li>{pt("androidStep1", lang)}</li>
                <li>{pt("androidStep2", lang)}</li>
                <li>{pt("androidStep3", lang)}</li>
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
  const [lang, setLang] = React.useState<PortalLang>(() =>
    initialData.telegramLinks.some((l) => l.language === "tg") ? "tg" : "en",
  );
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

  // Restore saved portal language preference & location sharing agreement
  React.useEffect(() => {
    try {
      const saved = localStorage.getItem("abn_driver_lang");
      if (saved === "en" || saved === "tg") setLang(saved);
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
    lang,
  });

  const chooseLang = (next: PortalLang) => {
    setLang(next);
    try {
      localStorage.setItem("abn_driver_lang", next);
    } catch {}
  };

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
      out.push({ id: l.id, label: `${l.ref} (${pt("activeWord", lang)} · ${l.dest_city ?? pt("loadWord", lang)})` });
    }
    for (const r of data.recent) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({ id: r.id, label: `${r.ref} (${r.pod ? pt("podSent", lang) : pt("needsPodWord", lang)})` });
    }
    return out;
  }, [data.loads, data.recent, lang]);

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
    k === "pickup" ? pt("pickupUpper", lang) : k === "delivery" ? pt("deliveryUpper", lang) : pt("stopUpper", lang);

  return (
    <div className="portal">
      {/* Compact top app bar inside /portal */}
      <div className="topbar" style={{ marginBottom: 10 }}>
        <div>
          <h1>
            {pt("hi", lang)}, {data.firstName}
          </h1>
          <div className="small muted">
            {current
              ? `${pt("loadWord", lang)} ${current.ref}${current.unit_no ? ` · ${pt("truckLabel", lang)} ${current.unit_no}` : ""}`
              : data.assignedTruckUnit
                ? `${pt("truckLabel", lang)} ${data.assignedTruckUnit} · ${pt("noActiveLoadShort", lang)}`
                : pt("appName", lang)}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="seg small" role="group" aria-label={pt("languageLabel", lang)}>
            <button
              type="button"
              onClick={() => chooseLang("en")}
              className={`border-0 rounded-none px-2.5 py-1.5 text-xs ${
                lang === "en" ? "bg-[#18181B] text-zinc-100 font-semibold" : "bg-transparent text-zinc-400"
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => chooseLang("tg")}
              className={`border-0 rounded-none px-2.5 py-1.5 text-xs ${
                lang === "tg" ? "bg-[#18181B] text-zinc-100 font-semibold" : "bg-transparent text-zinc-400"
              }`}
            >
              Тоҷикӣ
            </button>
          </div>
          {!isStandalone && bannerDismissed && (
            <button
              type="button"
              className="btn small min-h-[38px]"
              onClick={() => (installPrompt ? void triggerInstall() : setTab("more"))}
            >
              <IconDeviceMobile size={15} /> {pt("installApp", lang)}
            </button>
          )}
        </div>
      </div>

      {gpsSharing && (
        <SharingLocationBanner
          lastSeenAt={gpsState.lastSeenAt}
          queuedCount={gpsState.queuedGpsCount}
          lang={lang}
          onOpenTracking={() => setTab("tracking")}
          onStop={() => chooseGpsSharing(false)}
        />
      )}

      <OutboxBanner lang={lang} />

      {!online && snapshotAt && (
        <div className="notice small" style={{ marginBottom: 12 }}>
          {pt("showingSavedFrom", lang)} {dateTime(snapshotAt)}. {pt("changesSyncLater", lang)}
        </div>
      )}

      {tab === "load" && (
        <>
          {!isStandalone && !bannerDismissed && (
            <div className="panel flex items-center justify-between gap-2.5" style={{ padding: "10px 12px" }}>
              <div className="small">
                <b>{pt("addHomeTitle", lang)}</b>
                <div className="muted">{pt("addHomeShort", lang)}</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  className="primary small min-h-[38px]"
                  onClick={() => (installPrompt ? void triggerInstall() : setTab("more"))}
                >
                  {installPrompt ? pt("installBtn", lang) : pt("howBtn", lang)}
                </button>
                <button type="button" className="small min-h-[38px]" onClick={dismissBanner} aria-label="Dismiss install tip">
                  ✕
                </button>
              </div>
            </div>
          )}

          {unconfirmedAnnouncements.length > 0 && (
            <div className="panel border-blue-500/40">
              <h2>{pt("fromOffice", lang)}</h2>
              <div className="stack mt" style={{ gap: 10 }}>
                {unconfirmedAnnouncements.map((a) => (
                  <article key={a.id} className="portal-stop next">
                    <b>{a.title}</b>
                    <div className="small faint">
                      {a.sent_by ?? pt("officeSender", lang)} · {dateTime(a.sent_at)}
                    </div>
                    <p style={{ whiteSpace: "pre-wrap", margin: "6px 0 0", overflowWrap: "anywhere" }}>{a.body}</p>
                    <button
                      type="button"
                      className="primary big w-full justify-center mt"
                      disabled={!online || confirmingId === a.id}
                      onClick={() => void handleConfirmAnnouncement(a.id)}
                    >
                      {confirmingId === a.id ? pt("saving", lang) : pt("iReadIt", lang)}
                    </button>
                  </article>
                ))}
              </div>
            </div>
          )}

          {missingPod.length > 0 && (
            <div className="panel border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
              <div className="small">
                <b className="text-amber-400">{pt("podMissingPrefix", lang)}</b>{" "}
                {missingPod.slice(0, 3).map((r) => r.ref).join(", ")}
                {missingPod.length > 3 ? ` (+${missingPod.length - 3} ${pt("moreCount", lang)})` : ""}
              </div>
              <button
                type="button"
                className="primary small min-h-[42px] px-3"
                onClick={() => jumpToPapers(missingPod[0].id, "pod")}
              >
                {pt("uploadPodArrow", lang)}
              </button>
            </div>
          )}

          {!current ? (
            <>
              <div className="panel empty">
                <b>{pt("noLoadsTitle", lang)}</b>
                {pt("noLoadsSub", lang)}
              </div>
              <EmptyStatusCard
                readyForLoad={data.readyForLoad}
                hosHoursLeft={data.hosHoursLeft}
                preferredNextArea={data.preferredNextArea}
                lang={lang}
              />
            </>
          ) : (
            <div className="panel">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2 style={{ margin: 0 }}>
                  {pt("loadWord", lang)} {current.ref}
                </h2>
                <span className="badge info">{statusLabel(current.dispatch_status, lang)}</span>
              </div>
              <div className="small muted mt-1">
                {current.unit_no ? `${pt("truckLabel", lang)} ${current.unit_no} · ` : ""}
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
                  {pt("refsLabel", lang)} <span className="mono">{current.reference_numbers}</span>
                </div>
              )}
              {current.instructions && (
                <div className="notice small mt">
                  <b>{pt("instructionsLabel", lang)}</b> {current.instructions}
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
                          {pt("appointmentLabel", lang)}{" "}
                          {s.appt_start
                            ? `${dateTime(s.appt_start)}${s.appt_end ? ` – ${timeOnly(s.appt_end)}` : ""} CT`
                            : "—"}
                        </div>
                        {s.notes && <div className="small muted">{s.notes}</div>}
                        {s.arrived_at && (
                          <div className="small">
                            {pt("arrivedLabel", lang)} {dateTime(s.arrived_at)}
                            {s.result === "late"
                              ? ` · ${s.late_min} ${pt("minLateWord", lang)}`
                              : s.result
                                ? ` · ${pt("onTimeWord", lang)}`
                                : ""}
                            {s.departed_at ? ` · ${pt("leftWord", lang)} ${timeOnly(s.departed_at)}` : ""}
                            {s.stop_stage ? ` · ${s.stop_stage}` : ""}
                            {s.dock_door ? ` · ${pt("doorWord", lang)} ${s.dock_door}` : ""}
                          </div>
                        )}
                      </div>
                      <a
                        className="btn shrink-0 min-h-[44px] px-3"
                        href={mapUrl(s)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <IconMapPin size={16} /> {pt("mapBtn", lang)}
                      </a>
                    </div>
                    {s === nextStop && (
                      <div className="mt space-y-2.5">
                        <StopButtons
                          stopId={s.id}
                          arrived={Boolean(s.arrived_at)}
                          departed={Boolean(s.departed_at)}
                          lang={lang}
                        />
                        {s.arrived_at && !s.departed_at && (
                          <StopStageCard
                            loadId={current.id}
                            stopId={s.id}
                            stopKind={s.kind}
                            initialStage={s.stop_stage}
                            initialDoor={s.dock_door}
                            lang={lang}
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
                    lang={lang}
                  />
                )}

                {!(nextStop?.arrived_at && !nextStop?.departed_at) &&
                  ["dispatched", "in_transit", "picked_up"].includes(current.dispatch_status) && (
                    <RoadStatusCard loadId={current.id} lang={lang} />
                  )}

                {nextStop?.kind === "delivery" &&
                  (Boolean(nextStop.arrived_at) || current.dispatch_status === "at_delivery") && (
                    <DeliveryWrapCard
                      loadId={current.id}
                      lumperCents={current.lumper_cents}
                      onJumpToPaper={(docType) => jumpToPapers(current.id, docType)}
                      lang={lang}
                    />
                  )}
              </div>

              <div className="mt flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn big justify-center"
                  onClick={() => jumpToPapers(current.id, nextStop?.kind === "delivery" ? "pod" : "bol")}
                >
                  <IconCamera size={18} /> {pt("sendPaperworkBtn", lang)}
                </button>
              </div>

              <h3 className="mt">{pt("messageOffice", lang)}</h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!online) {
                    setNoteMsg(pt("needsSignalNote", lang));
                    return;
                  }
                  const form = e.currentTarget;
                  const fd = new FormData(form);
                  setNoteMsg(null);
                  startNote(async () => {
                    await driverNote(current.id, fd);
                    form.reset();
                    setNoteMsg(pt("sentDispatch", lang));
                    router.refresh();
                  });
                }}
                className="row mt-1"
              >
                <input
                  name="body"
                  placeholder={pt("messagePlaceholder", lang)}
                  aria-label={pt("messageOffice", lang)}
                  className="min-h-[46px]"
                  style={{ flex: 1 }}
                />
                <button className="primary min-h-[46px] px-4" disabled={notePending}>
                  {notePending ? pt("sending", lang) : pt("sendBtn", lang)}
                </button>
              </form>
              {noteMsg && <div className="small muted mt-1">{noteMsg}</div>}
              {data.events.length > 0 && (
                <ul className="small muted mt" style={{ paddingLeft: 16 }}>
                  {data.events.map((e, i) => (
                    <li key={i}>
                      {dateTime(e.ts)} ·{" "}
                      {e.body ?? (e.to_status ? statusLabel(e.to_status, lang) : "")}
                      {e.source === "driver" ? ` ${pt("youTag", lang)}` : ""}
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
            lang={lang}
          />

          {upcoming.length > 0 && (
            <div className="panel">
              <h2>{pt("nextLoads", lang)}</h2>
              {upcoming.map((l) => (
                <div key={l.id} className="small" style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                  <b>{l.ref}</b> · {pt("pickupWord", lang)} {date(l.pu_date)} · {l.origin_city}, {l.origin_state} → {l.dest_city},{" "}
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
            <h2>{pt("sendPaperworkBtn", lang)}</h2>
            {paperOptions.length === 0 ? (
              <p className="small muted">{pt("noLoadsForPapers", lang)}</p>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="portal-paper-load">{pt("loadWord", lang)}</label>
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
                  <UploadPaper loadId={activePaperLoadId} defaultType={paperDocType} lang={lang} />
                )}
                {activePaperLoadId != null && data.docs.filter((x) => x.load_id === activePaperLoadId).length > 0 && (
                  <div className="small muted">
                    {pt("sentLabel", lang)}{" "}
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
              <h2>{pt("recentLoadsPods", lang)}</h2>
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
                      <span className="badge ok shrink-0">{pt("podSent", lang)}</span>
                    ) : (
                      <button
                        type="button"
                        className="small primary shrink-0 min-h-[38px]"
                        onClick={() => jumpToPapers(r.id, "pod")}
                      >
                        {pt("uploadPodBtn", lang)}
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
            <h2>{pt("tabTracking", lang)}</h2>
            <span className={`badge ${online ? "info" : "warn"}`}>
              {online ? pt("onlineBadge", lang) : pt("offlineBadge", lang)}
            </span>
          </div>
          <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3 space-y-1 text-sm">
            <div className="small muted">{pt("assignedTruck", lang)}</div>
            <div className="font-mono font-semibold text-zinc-100">
              {data.assignedTruckUnit ? `${pt("truckLabel", lang)} ${data.assignedTruckUnit}` : pt("noTruckAssigned", lang)}
            </div>
            {current && (
              <div className="small muted">
                {pt("activeLoadLabel", lang)} <span className="font-mono text-zinc-200">{current.ref}</span>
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
            lang={lang}
            onToggle={chooseGpsSharing}
          />
          {current && stopsOf(current.id).some((s) => s.arrived_at) && (
            <div className="space-y-1.5">
              <h3>{pt("stopStamps", lang)}</h3>
              {stopsOf(current.id)
                .filter((s) => s.arrived_at)
                .map((s) => (
                  <div key={s.id} className="small rounded border border-[#27272A] bg-[#09090B] px-3 py-2">
                    <b>
                      {s.seq}. {s.city}, {s.state}
                    </b>
                    <div className="muted">
                      {pt("arrivedLabel", lang)} {dateTime(s.arrived_at)}
                      {s.departed_at ? ` · ${pt("leftWord", lang)} ${dateTime(s.departed_at)}` : ""}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {tab === "pay" && (
        <div className="panel">
          <h2>{pt("myPay", lang)}</h2>
          {data.settlements.length === 0 ? (
            <p className="small muted mt">{pt("noSettlements", lang)}</p>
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
                          <span className="badge ok">{pt("paidBadge", lang)}</span>
                        ) : (
                          <span className="badge">{pt("approvedBadge", lang)}</span>
                        )}
                      </td>
                      <td className="num">
                        <a className="btn small min-h-[38px]" href={`/statement/${s.id}`} target="_blank" rel="noreferrer">
                          {pt("statementBtn", lang)}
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
              <h3 className="mt">{pt("advancesDeposits", lang)}</h3>
              <div className="small">
                {pt("balanceLabel", lang)} <b>{moneyExact(data.balance)}</b>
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
          <div className="panel flex items-center justify-between gap-2">
            <h2 style={{ margin: 0 }}>{pt("languageLabel", lang)}</h2>
            <div className="seg" role="group" aria-label={pt("languageLabel", lang)}>
              <button
                type="button"
                onClick={() => chooseLang("en")}
                className={`border-0 rounded-none px-3 py-2 text-xs min-h-[40px] ${
                  lang === "en" ? "bg-[#18181B] text-zinc-100 font-semibold" : "bg-transparent text-zinc-400"
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => chooseLang("tg")}
                className={`border-0 rounded-none px-3 py-2 text-xs min-h-[40px] ${
                  lang === "tg" ? "bg-[#18181B] text-zinc-100 font-semibold" : "bg-transparent text-zinc-400"
                }`}
              >
                Тоҷикӣ
              </button>
            </div>
          </div>

          <InstallGuide
            canPrompt={Boolean(installPrompt)}
            isStandalone={isStandalone}
            isIos={isIos}
            onInstall={() => void triggerInstall()}
            lang={lang}
          />

          {data.announcements.length > 0 && (
            <div className="panel">
              <h2>{pt("fromOffice", lang)}</h2>
              <div className="stack mt" style={{ gap: 10 }}>
                {data.announcements.map((a) => {
                  const waiting = a.needs_confirm && !a.confirmed_at;
                  return (
                    <article key={a.id} className={`portal-stop ${waiting ? "next" : ""}`}>
                      <b>{a.title}</b>
                      <div className="small faint">
                        {a.sent_by ?? pt("officeSender", lang)} · {dateTime(a.sent_at)}
                      </div>
                      <p style={{ whiteSpace: "pre-wrap", margin: "6px 0 0", overflowWrap: "anywhere" }}>{a.body}</p>
                      {waiting ? (
                        <button
                          type="button"
                          className="primary big w-full justify-center mt"
                          disabled={!online || confirmingId === a.id}
                          onClick={() => void handleConfirmAnnouncement(a.id)}
                        >
                          {confirmingId === a.id ? pt("saving", lang) : pt("iReadIt", lang)}
                        </button>
                      ) : (
                        a.confirmed_at && (
                          <div className="small pos" style={{ marginTop: 6 }}>
                            {pt("youConfirmed", lang)} {dateTime(a.confirmed_at)}
                          </div>
                        )
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          <DaysOff items={data.daysOff} today={data.today} lang={lang} />

          <TelegramPairCard links={data.telegramLinks} />

          <AccidentReport officePhone={data.officePhone} lang={lang} />

          <div className="panel flex flex-wrap gap-2">
            <Link href="/account" className="btn big justify-center">
              <IconUser size={18} /> {pt("accountBtn", lang)}
            </Link>
            <button type="button" className="btn big danger justify-center" onClick={() => void handleSignOut()}>
              <IconLogout size={18} /> {pt("signOutBtn", lang)}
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
            <span>{pt("tabLoad", lang)}</span>
            {unconfirmedAnnouncements.length > 0 && <span className="tab-dot" aria-label="Unread notice" />}
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "papers" ? "on" : ""}`}
            aria-current={tab === "papers" ? "page" : undefined}
            onClick={() => setTab("papers")}
          >
            <IconCamera size={20} stroke={1.75} />
            <span>{pt("tabPapers", lang)}</span>
            {missingPod.length > 0 && <span className="tab-dot" aria-label="Missing POD" />}
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "tracking" ? "on" : ""}`}
            aria-current={tab === "tracking" ? "page" : undefined}
            onClick={() => setTab("tracking")}
          >
            <IconMapPin size={20} stroke={1.75} />
            <span>{pt("tabTracking", lang)}</span>
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "pay" ? "on" : ""}`}
            aria-current={tab === "pay" ? "page" : undefined}
            onClick={() => setTab("pay")}
          >
            <IconCash size={20} stroke={1.75} />
            <span>{pt("tabPay", lang)}</span>
          </button>
          <button
            type="button"
            className={`portal-tab ${tab === "more" ? "on" : ""}`}
            aria-current={tab === "more" ? "page" : undefined}
            onClick={() => setTab("more")}
          >
            <IconDots size={20} stroke={1.75} />
            <span>{pt("tabMore", lang)}</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
