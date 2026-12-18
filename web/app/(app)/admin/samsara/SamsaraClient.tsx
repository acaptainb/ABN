"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLive } from "@/components/Live";

export function SamsaraStatusPoller({
  watching,
  showCheckingBanner,
  workerRunning,
  initialSignature,
}: {
  watching: boolean;
  showCheckingBanner: boolean;
  workerRunning: boolean;
  initialSignature: string;
}) {
  const router = useRouter();
  const sigRef = useRef(initialSignature);
  const [liveWorker, setLiveWorker] = useState(workerRunning);
  const [waitedLong, setWaitedLong] = useState(false);

  useEffect(() => {
    sigRef.current = initialSignature;
    setLiveWorker(workerRunning);
    if (!watching) setWaitedLong(false);
  }, [initialSignature, workerRunning, watching]);

  useLive(["fleet"], () => {
    router.refresh();
  });

  useEffect(() => {
    if (!watching) return;
    const startedAt = Date.now();
    const timer = setInterval(async () => {
      if (Date.now() - startedAt > 16_000) setWaitedLong(true);
      try {
        const res = await fetch("/api/samsara/status", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as {
          account: { status: string; active: boolean; last_ok_at: string | null; last_error: string | null } | null;
          feeds: { feed: string; status: string; items: number }[];
          workerRunning: boolean;
        };
        setLiveWorker(data.workerRunning);
        const nextSig = JSON.stringify({
          s: data.account?.status ?? null,
          a: data.account?.active ?? null,
          e: data.account?.last_error ?? null,
          f: data.feeds.map((f) => `${f.feed}:${f.status}:${f.items}`),
        });
        if (nextSig !== sigRef.current) {
          sigRef.current = nextSig;
          router.refresh();
        }
      } catch {
        // ignore transient network errors while polling
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [watching, router]);

  if (!showCheckingBanner) return null;

  return (
    <div className="notice mt" role="status" aria-live="polite">
      <div className="row" style={{ gap: 8 }}>
        <span className="dot-status blue" aria-hidden="true" />
        <b>Checking…</b>
        <span className="small muted">
          Waiting for the ABN worker to test your Samsara token and load your fleet. This updates by itself.
        </span>
      </div>
      {(!liveWorker || waitedLong) && (
        <p className="small neg" style={{ margin: "6px 0 0" }}>
          {!liveWorker
            ? "The ABN worker is not running right now, so it hasn't checked Samsara yet. Start the worker and this screen will update by itself."
            : "Still waiting on the ABN worker. Make sure the worker process is running."}
        </p>
      )}
    </div>
  );
}

export function ConfirmAction({
  label,
  confirmLabel,
  explanation,
  tone = "default",
  action,
}: {
  label: string;
  confirmLabel: string;
  explanation: string;
  tone?: "default" | "danger";
  action: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        className={`small ${tone === "danger" ? "danger" : ""}`}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
    );
  }

  return (
    <div className="panel" style={{ padding: "10px 12px", borderColor: tone === "danger" ? "rgba(244, 63, 94, 0.35)" : "var(--line-2)" }}>
      <p className="small" style={{ margin: "0 0 8px" }}>{explanation}</p>
      <div className="row" style={{ gap: 8 }}>
        <form action={action}>
          <button type="submit" className={`small ${tone === "danger" ? "danger" : "primary"}`}>
            {confirmLabel}
          </button>
        </form>
        <button type="button" className="small" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
