"use client";
import { useCallback, useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { countOutbox, enqueueOutbox, flushOutbox, listOutbox } from "./outbox";

function subscribeOnline(cb: () => void) {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

/** Banner showing offline connectivity and any IndexedDB-queued driver actions. */
export function OutboxBanner() {
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
  const [queued, setQueued] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const router = useRouter();

  const syncNow = useCallback(async () => {
    setSyncing(true);
    setMsg(null);
    const res = await flushOutbox();
    setQueued(res.remaining);
    setSyncing(false);
    if (res.error) setMsg(res.error);
    if (res.synced > 0) {
      setMsg(`Synced ${res.synced} queued item${res.synced === 1 ? "" : "s"}.`);
      router.refresh();
    }
  }, [router]);

  useEffect(() => {
    let active = true;
    const onOnline = () => {
      void flushOutbox().then((res) => {
        if (!active) return;
        setQueued(res.remaining);
        if (res.error) setMsg(res.error);
        if (res.synced > 0) {
          setMsg(`Synced ${res.synced} queued item${res.synced === 1 ? "" : "s"}.`);
          router.refresh();
        }
      });
    };
    const onOutbox = () => {
      void countOutbox().then((n) => {
        if (active) setQueued(n);
      });
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("abn:outbox", onOutbox);
    void countOutbox().then((n) => {
      if (!active) return;
      setQueued(n);
      if (n > 0 && navigator.onLine) {
        onOnline();
      }
    });

    return () => {
      active = false;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("abn:outbox", onOutbox);
    };
  }, [router]);

  if (online && queued === 0 && !msg) return null;

  return (
    <div className={`panel flex flex-wrap items-center justify-between gap-2 text-xs ${!online ? "border-amber-500/40" : ""}`} style={{ marginBottom: 12 }}>
      <div className="space-y-0.5">
        {!online && <div className="font-medium text-amber-400">Offline mode — taps &amp; photos are saved locally on this phone.</div>}
        {queued > 0 && (
          <div className="font-mono text-zinc-200">
            {queued} item{queued === 1 ? "" : "s"} queued in offline outbox
          </div>
        )}
        {msg && <div className="text-zinc-400">{msg}</div>}
      </div>
      {queued > 0 && online && (
        <button type="button" className="primary small min-h-[38px] px-3" disabled={syncing} onClick={() => void syncNow()}>
          {syncing ? "Syncing…" : "Sync now"}
        </button>
      )}
    </div>
  );
}

/** Big Arrived / Left buttons. Falls back to IndexedDB offline outbox if signal drops. */
export function StopButtons({ stopId, arrived, departed }: { stopId: number; arrived: boolean; departed: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [queuedStop, setQueuedStop] = useState<{ arrived: boolean; departed: boolean }>({ arrived: false, departed: false });
  const router = useRouter();

  useEffect(() => {
    let active = true;
    const checkQueued = () => {
      void listOutbox().then((items) => {
        if (!active) return;
        const forStop = items.filter((it) => it.kind === "stop" && it.stopId === stopId);
        setQueuedStop({
          arrived: forStop.some((it) => it.kind === "stop" && it.which === "arrived"),
          departed: forStop.some((it) => it.kind === "stop" && it.which === "departed"),
        });
      });
    };
    checkQueued();
    window.addEventListener("abn:outbox", checkQueued);
    return () => {
      active = false;
      window.removeEventListener("abn:outbox", checkQueued);
    };
  }, [stopId]);

  const effectiveArrived = arrived || queuedStop.arrived;
  const effectiveDeparted = departed || queuedStop.departed;

  const tap = (which: "arrived" | "departed") => {
    setMsg(null);
    const send = (lat: number | null, lon: number | null) =>
      start(async () => {
        const queueOffline = async () => {
          await enqueueOutbox({ kind: "stop", stopId, which, lat, lon, queuedAt: new Date().toISOString() });
          setMsg("Saved offline — will sync automatically when signal returns.");
        };

        if (typeof navigator !== "undefined" && !navigator.onLine) {
          await queueOffline();
          return;
        }
        try {
          const r = await fetch("/api/portal/stop", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ stopId, which, lat, lon }),
          });
          if (r.ok) {
            router.refresh();
            return;
          }
          if (r.status >= 500) {
            await queueOffline();
            return;
          }
          const j = await r.json().catch(() => ({}));
          setMsg(j.error ?? "Could not update stop.");
        } catch {
          await queueOffline();
        }
      });

    if (!navigator.geolocation) return send(null, null);
    navigator.geolocation.getCurrentPosition(
      (p) => send(p.coords.latitude, p.coords.longitude),
      () => send(null, null),
      { timeout: 8000, maximumAge: 60000 },
    );
  };

  if (effectiveDeparted) {
    return (
      <span className={`badge ${departed ? "ok" : "med"}`}>
        {departed ? "Done" : "Left (saved offline)"}
      </span>
    );
  }
  return (
    <div className="stack" style={{ gap: 6 }}>
      {queuedStop.arrived && !arrived && (
        <span className="small text-amber-400">Arrival saved offline — tap I left when ready.</span>
      )}
      <div className="row">
        {!effectiveArrived && (
          <button
            type="button"
            className="primary big w-full justify-center"
            disabled={pending}
            onClick={() => tap("arrived")}
          >
            {pending ? "Saving…" : "I arrived"}
          </button>
        )}
        {effectiveArrived && (
          <button
            type="button"
            className="primary big w-full justify-center"
            disabled={pending}
            onClick={() => tap("departed")}
          >
            {pending ? "Saving…" : "I left"}
          </button>
        )}
      </div>
      {msg && <span className={`small ${queuedStop.arrived || queuedStop.departed ? "text-amber-400" : "neg"}`}>{msg}</span>}
    </div>
  );
}

/** Photo upload: resized to ~1600px max edge on the phone first (faster on weak LTE). */
export async function shrinkImage(f: File): Promise<Blob> {
  if (!f.type.startsWith("image/") || f.type.includes("hei")) return f;
  const img = await createImageBitmap(f).catch(() => null);
  if (!img) return f;
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return await new Promise((res) => c.toBlob((b) => res(b ?? f), "image/jpeg", 0.82));
}

const DOC_TYPES = [
  ["bol", "BOL"],
  ["pod", "POD"],
  ["lumper", "Lumper"],
  ["scale", "Scale"],
  ["receipt", "Receipt"],
] as const;

export function UploadPaper({
  loadId,
  defaultType = "bol",
}: {
  loadId: number;
  defaultType?: string;
}) {
  const [type, setType] = useState(defaultType);
  const [state, setState] = useState<"idle" | "sending" | "done" | "queued" | string>("idle");
  const router = useRouter();

  useEffect(() => {
    setType(defaultType);
  }, [defaultType]);

  const send = async (files: FileList | null) => {
    if (!files?.length) return;
    setState("sending");

    const prepared: { name: string; type: string; blob: Blob }[] = [];
    for (const f of Array.from(files)) {
      const b = await shrinkImage(f);
      const name = b === f ? f.name : f.name.replace(/\.[^.]+$/, "") + ".jpg";
      prepared.push({ name, type: b.type || f.type || "image/jpeg", blob: b });
    }

    const queueOffline = async () => {
      await enqueueOutbox({
        kind: "upload",
        loadId,
        docType: type,
        files: prepared,
        queuedAt: new Date().toISOString(),
      });
      setState("queued");
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      await queueOffline();
      return;
    }

    const fd = new FormData();
    fd.set("load_id", String(loadId));
    fd.set("doc_type", type);
    for (const p of prepared) {
      fd.append("file", p.blob, p.name);
    }

    try {
      const r = await fetch("/api/portal/upload", { method: "POST", body: fd });
      if (r.ok) {
        setState("done");
        router.refresh();
        return;
      }
      if (r.status >= 500) {
        await queueOffline();
        return;
      }
      const j = await r.json().catch(() => ({}));
      setState(j.error ?? "Upload failed — try again");
    } catch {
      await queueOffline();
    }
  };

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5" role="radiogroup" aria-label="Paper type">
        {DOC_TYPES.map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={type === k}
            onClick={() => setType(k)}
            className={`justify-center min-h-[42px] text-xs font-medium ${
              type === k ? "border-zinc-300 bg-[#F4F4F5] text-[#09090B] font-semibold" : "border-[#27272A] bg-[#09090B] text-zinc-300"
            }`}
          >
            {l}
          </button>
        ))}
      </div>
      <label className="btn primary big justify-center" style={{ textAlign: "center" }}>
        {state === "sending" ? "Compressing & sending…" : "Take photo / choose file"}
        <input type="file" accept="image/*,application/pdf" capture="environment" multiple hidden onChange={(e) => send(e.target.files)} />
      </label>
      {state === "done" && <span className="small pos">Sent to the office ✓</span>}
      {state === "queued" && <span className="small text-amber-400">Saved in offline outbox — will upload automatically when online.</span>}
      {state !== "idle" && state !== "sending" && state !== "done" && state !== "queued" && <span className="small neg">{state}</span>}
    </div>
  );
}
