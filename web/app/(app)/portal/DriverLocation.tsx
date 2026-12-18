"use client";

import * as React from "react";
import { IconMapPin, IconPower } from "@tabler/icons-react";
import { dateTime } from "@/lib/format";
import { enqueueOutbox, listOutbox } from "./outbox";

export const GPS_SHARING_STORAGE_KEY = "abn_driver_gps_sharing";

type WakeLockSentinelLike = { release: () => Promise<void> };
type NavigatorWithWakeLock = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
};

function milesBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function useDriverLocationSharing({
  enabled,
  initialPhoneSeenAt,
}: {
  enabled: boolean;
  initialPhoneSeenAt: string | null;
}) {
  const [lastSeenAt, setLastSeenAt] = React.useState<string | null>(initialPhoneSeenAt);
  const [wakeLocked, setWakeLocked] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [queuedGpsCount, setQueuedGpsCount] = React.useState(0);

  const lastPointRef = React.useRef<{ ts: number; lat: number; lon: number } | null>(null);
  const sendingRef = React.useRef(false);

  React.useEffect(() => {
    setLastSeenAt((prev) => {
      if (!prev) return initialPhoneSeenAt;
      if (!initialPhoneSeenAt) return prev;
      return Date.parse(initialPhoneSeenAt) > Date.parse(prev) ? initialPhoneSeenAt : prev;
    });
  }, [initialPhoneSeenAt]);

  // Track count of offline-queued GPS points.
  React.useEffect(() => {
    const syncCount = () => {
      void listOutbox().then((rows) => {
        setQueuedGpsCount(rows.filter((r) => r.kind === "gps").length);
      });
    };
    syncCount();
    window.addEventListener("abn:outbox", syncCount);
    return () => window.removeEventListener("abn:outbox", syncCount);
  }, []);

  // Keep screen awake while sharing and visible; release immediately when sharing stops.
  React.useEffect(() => {
    if (!enabled) {
      setWakeLocked(false);
      return;
    }
    let released = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const acquire = async () => {
      if (released || document.visibilityState !== "visible") return;
      const wl = (navigator as NavigatorWithWakeLock).wakeLock;
      if (!wl) {
        setWakeLocked(false);
        return;
      }
      try {
        sentinel = await wl.request("screen");
        if (!released) setWakeLocked(true);
      } catch {
        if (!released) setWakeLocked(false);
      }
    };

    void acquire();
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void acquire();
      } else {
        setWakeLocked(false);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVis);
      setWakeLocked(false);
      if (sentinel) void sentinel.release().catch(() => {});
    };
  }, [enabled]);

  // Watch GPS position cleanly while sharing is ON (~1 min or >= 0.2 mi movement).
  React.useEffect(() => {
    if (!enabled) {
      lastPointRef.current = null;
      setError(null);
      return;
    }
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setError("This browser does not support live location.");
      return;
    }

    let cancelled = false;
    const transmitPoint = async (pos: GeolocationPosition) => {
      const { latitude, longitude, speed, heading } = pos.coords;
      const nowMs = Date.now();
      const prev = lastPointRef.current;
      if (prev) {
        const elapsed = nowMs - prev.ts;
        const movedMi = milesBetween(prev.lat, prev.lon, latitude, longitude);
        if (elapsed < 55_000 && !(movedMi >= 0.2 && elapsed >= 18_000)) {
          return;
        }
      }
      if (sendingRef.current) return;
      sendingRef.current = true;
      lastPointRef.current = { ts: nowMs, lat: latitude, lon: longitude };

      const tsIso = new Date(nowMs).toISOString();
      const speedMph = speed != null && Number.isFinite(speed) && speed >= 0 ? Math.round(speed * 2.23694 * 10) / 10 : null;
      const headingDeg = heading != null && Number.isFinite(heading) && heading >= 0 ? Math.round(heading * 10) / 10 : null;

      try {
        if (!navigator.onLine) {
          throw new Error("offline");
        }
        const res = await fetch("/api/portal/gps", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ts: tsIso,
            lat: latitude,
            lon: longitude,
            speedMph,
            heading: headingDeg,
          }),
        });
        if (cancelled) return;
        if (res.ok) {
          setLastSeenAt(tsIso);
          setError(null);
        } else if (res.status === 429) {
          // Server rate-limited too-frequent fix cleanly; do not overwrite lastSeenAt or queue.
        } else if (res.status >= 400 && res.status < 500) {
          const j = await res.json().catch(() => ({}));
          setError(j.reason === "no_truck" ? "Assign a truck/load first so location points attach to your truck." : j.error ?? null);
        } else {
          await enqueueOutbox({
            kind: "gps",
            ts: tsIso,
            lat: latitude,
            lon: longitude,
            speedMph,
            heading: headingDeg,
            queuedAt: tsIso,
          });
        }
      } catch {
        if (!cancelled) {
          await enqueueOutbox({
            kind: "gps",
            ts: tsIso,
            lat: latitude,
            lon: longitude,
            speedMph,
            heading: headingDeg,
            queuedAt: tsIso,
          }).catch(() => {});
        }
      } finally {
        sendingRef.current = false;
      }
    };

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        void transmitPoint(pos);
      },
      (geoErr) => {
        if (cancelled) return;
        if (geoErr.code === 1) {
          setError("Location permission was denied. Allow location in browser/phone settings and try again.");
        } else {
          setError(geoErr.message || null);
        }
      },
      { enableHighAccuracy: true, maximumAge: 15_000, timeout: 15_000 },
    );

    return () => {
      cancelled = true;
      navigator.geolocation.clearWatch(watchId);
    };
  }, [enabled]);

  return { lastSeenAt, wakeLocked, error, queuedGpsCount };
}

export function SharingLocationBanner({
  lastSeenAt,
  queuedCount,
  onOpenTracking,
  onStop,
}: {
  lastSeenAt: string | null;
  queuedCount: number;
  onOpenTracking: () => void;
  onStop: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-2 z-30 mb-2.5 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/90 backdrop-blur px-3 py-2 text-xs text-emerald-100 shadow-lg"
    >
      <button
        type="button"
        onClick={onOpenTracking}
        className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left text-emerald-100"
      >
        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 animate-pulse" />
        <div className="min-w-0 truncate">
          <b className="font-semibold text-emerald-200">Sharing location</b>
          {lastSeenAt ? (
            <span className="text-emerald-200/80"> · {dateTime(lastSeenAt)}</span>
          ) : queuedCount > 0 ? (
            <span className="text-emerald-200/80"> · {queuedCount} point(s) queued offline</span>
          ) : null}
        </div>
      </button>
      <button
        type="button"
        onClick={onStop}
        className="shrink-0 rounded-md border border-emerald-400/40 bg-emerald-900/70 px-2.5 py-1 text-xs font-medium text-emerald-100 min-h-[34px]"
      >
        Stop
      </button>
    </div>
  );
}

export function LocationTrackingCard({
  sharing,
  hasTruck,
  lastPhoneAt,
  lastEldAt,
  wakeLocked,
  error,
  queuedCount,
  onToggle,
}: {
  sharing: boolean;
  hasTruck: boolean;
  lastPhoneAt: string | null;
  lastEldAt: string | null;
  wakeLocked: boolean;
  error: string | null;
  queuedCount: number;
  onToggle: (next: boolean) => void;
}) {
  return (
    <div className="space-y-3">
      <div
        className={`rounded-lg border p-3.5 space-y-3 ${
          sharing ? "border-emerald-500/40 bg-emerald-950/20" : "border-[#27272A] bg-[#09090B]"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-semibold text-sm text-zinc-100">
              <IconMapPin size={16} className={sharing ? "text-emerald-400" : "text-zinc-400"} />
              <span>Share location while app is open</span>
            </div>
            <div className={`small mt-0.5 ${sharing ? "text-emerald-300" : "muted"}`}>
              {sharing ? "Sharing live points" : "Off until you agree"}
            </div>
          </div>
          <span className={`badge shrink-0 ${sharing ? "ok" : ""}`}>
            {sharing ? "Sharing location" : "OFF"}
          </span>
        </div>

        <button
          type="button"
          onClick={() => onToggle(!sharing)}
          className={`w-full min-h-[48px] text-sm font-semibold justify-center ${
            sharing ? "bg-red-950/60 border-red-500/40 text-red-200" : "primary"
          }`}
        >
          <IconPower size={16} />
          {sharing ? "Stop sharing location" : "I agree — Start sharing location"}
        </button>

        {!hasTruck && (
          <div className="small text-amber-300">Assign a truck/load first so location points attach to your truck.</div>
        )}
        {error && <div className="small text-red-300">{error}</div>}
        {queuedCount > 0 && (
          <div className="small text-amber-200">{queuedCount} point(s) queued offline</div>
        )}

        <div className="grid grid-cols-1 gap-1.5 border-t border-[#27272A] pt-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="muted">Phone last seen:</span>
            <span className="font-mono text-zinc-200">
              {lastPhoneAt ? dateTime(lastPhoneAt) : "Not shared yet"}
            </span>
          </div>
          {lastEldAt && (
            <div className="flex items-center justify-between gap-2">
              <span className="muted">Truck ELD/GPS:</span>
              <span className="font-mono text-zinc-200">{dateTime(lastEldAt)}</span>
            </div>
          )}
          {sharing && (
            <div className="muted pt-0.5">
              {wakeLocked ? "Screen kept awake while sharing" : "Keep your screen on manually while sharing"}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3 text-xs text-zinc-300 space-y-1.5">
        <div>
          <b className="text-zinc-100">Who sees it and when:</b> Your dispatch team and live fleet map see your truck&apos;s location only while this switch is ON and ABN Driver is open. Hardware ELD/GPS stays primary whenever fresh. Sharing stops automatically when you sign out.
        </div>
      </div>

      <div className="notice small">
        <b>Important web-app limit:</b> A web app cannot track when your phone screen is locked or while another app such as Google Maps is in front. When switching to navigation, updates pause until you return here.
      </div>
    </div>
  );
}
