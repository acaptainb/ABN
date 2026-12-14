"use client";

import * as React from "react";

function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buf = new ArrayBuffer(rawData.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < rawData.length; ++i) view[i] = rawData.charCodeAt(i);
  return buf;
}

export function PushCard({ configured, publicKey, initialCount }: { configured: boolean; publicKey: string | null; initialCount: number }) {
  const supported = React.useSyncExternalStore(
    () => () => {},
    () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window,
    () => false,
  );
  const [subscribed, setSubscribed] = React.useState(false);
  const [count, setCount] = React.useState(initialCount);
  const [msg, setMsg] = React.useState<{ text: string; err?: boolean } | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker.getRegistration("/sw.js").then(async (reg) => {
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      setSubscribed(Boolean(sub));
    }).catch(() => {});
  }, [supported]);

  async function enablePush() {
    if (!publicKey) return;
    setBusy(true);
    setMsg(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setMsg({ text: "Browser permission was denied.", err: true });
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      }));
      const json = sub.toJSON();
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint, keys: json.keys }),
      });
      if (!res.ok) {
        const d = (await res.json()) as { error?: string };
        setMsg({ text: d.error || "Could not save subscription.", err: true });
        return;
      }
      setSubscribed(true);
      setCount((c) => Math.max(1, c));
      setMsg({ text: "Push notifications enabled on this device." });
    } catch (e) {
      setMsg({ text: (e as Error).message || "Push setup failed.", err: true });
    } finally {
      setBusy(false);
    }
  }

  async function disablePush() {
    setBusy(true);
    setMsg(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      await fetch("/api/push/subscribe", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: sub?.endpoint ?? "" }),
      });
      if (sub) await sub.unsubscribe();
      setSubscribed(false);
      setCount((c) => Math.max(0, c - 1));
      setMsg({ text: "Push notifications turned off on this device." });
    } catch (e) {
      setMsg({ text: (e as Error).message || "Could not turn off push.", err: true });
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/push/test", { method: "POST" });
      const d = (await res.json()) as { error?: string; sent?: number };
      if (!res.ok) setMsg({ text: d.error || "Test failed.", err: true });
      else setMsg({ text: `Sent test notification to ${d.sent} device(s).` });
    } catch {
      setMsg({ text: "Network error sending test.", err: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ marginBottom: 14 }}>
      <div className="panel-head">
        <h2>Phone &amp; Browser Push</h2>
        <span className={`badge ${subscribed ? "ok" : configured ? "info" : "warn"}`}>
          {subscribed ? `Active (${count} device${count === 1 ? "" : "s"})` : configured ? "Ready" : "Needs server keys"}
        </span>
      </div>
      <p className="small muted">
        Receive instant alerts on this computer or phone (requires HTTPS via Cloudflare Tunnel or Tailscale; on iPhone, add ABN to your Home Screen first).
      </p>
      {!configured ? (
        <p className="small muted mt">
          Set <span className="mono">VAPID_PUBLIC_KEY</span> and <span className="mono">VAPID_PRIVATE_KEY</span> in <span className="mono">web/.env.local</span> to turn on Web Push.
        </p>
      ) : !supported ? (
        <p className="small muted mt">This browser context does not support Web Push (needs HTTPS or localhost).</p>
      ) : (
        <div className="row mt" style={{ gap: 8 }}>
          {!subscribed ? (
            <button type="button" className="primary small" disabled={busy} onClick={enablePush}>
              {busy ? "Enabling…" : "Enable push on this device"}
            </button>
          ) : (
            <>
              <button type="button" className="btn small" disabled={busy} onClick={sendTest}>
                Send test push
              </button>
              <button type="button" className="btn small" disabled={busy} onClick={disablePush}>
                Turn off on this device
              </button>
            </>
          )}
        </div>
      )}
      {msg && <div className={`${msg.err ? "error" : "success"} small mt`}>{msg.text}</div>}
    </div>
  );
}
