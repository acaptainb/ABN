"use client";

import * as React from "react";
import { Link2, Copy, Check, ShieldOff } from "lucide-react";

export function ShareTrackingCard({
  loadId,
  initialLink,
  createAction,
  revokeAction,
  disabled,
}: {
  loadId: number;
  initialLink: { token: string; expires_at: string; views: number; last_seen_at: string | null } | null;
  createAction: (id: number) => Promise<{ token?: string; error?: string }>;
  revokeAction: (id: number) => Promise<{ error?: string }>;
  disabled?: boolean;
}) {
  const [token, setToken] = React.useState<string | null>(initialLink?.token ?? null);
  const [busy, setBusy] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  const path = token ? `/track/${token}` : null;

  async function onCreate() {
    setBusy(true);
    setErr(null);
    try {
      const r = await createAction(loadId);
      if (r.error || !r.token) setErr(r.error ?? "Could not create tracking link");
      else setToken(r.token);
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke() {
    setBusy(true);
    setErr(null);
    try {
      const r = await revokeAction(loadId);
      if (r.error) setErr(r.error);
      else setToken(null);
    } finally {
      setBusy(false);
    }
  }

  async function onCopy() {
    if (!path) return;
    const url = typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="panel space-y-2.5">
      <div className="panel-head mb-0">
        <h2>Broker live tracking</h2>
        {token && initialLink && (
          <span className="font-mono text-[11px] text-zinc-400">
            {initialLink.views} view{initialLink.views === 1 ? "" : "s"}
          </span>
        )}
      </div>
      <p className="small muted">
        Read-only status link for brokers (stops, ETA, ~0.7 mi GPS area). Never exposes rates, driver info, or notes.
      </p>

      {err && <div className="error text-xs">{err}</div>}

      {token && path ? (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 rounded border border-[#27272A] bg-[#09090B] px-2.5 py-1.5 text-xs">
            <a href={path} target="_blank" rel="noreferrer" className="truncate font-mono text-sky-400 hover:underline flex-1">
              {path}
            </a>
            <button type="button" className="small inline-flex items-center gap-1" onClick={onCopy}>
              {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          {!disabled && (
            <button type="button" className="small danger inline-flex items-center gap-1" onClick={onRevoke} disabled={busy}>
              <ShieldOff className="h-3 w-3" /> {busy ? "Turning off…" : "Turn off link"}
            </button>
          )}
        </div>
      ) : !disabled ? (
        <button type="button" className="small inline-flex items-center gap-1.5" onClick={onCreate} disabled={busy}>
          <Link2 className="h-3.5 w-3.5" /> {busy ? "Generating…" : "Share tracking link"}
        </button>
      ) : (
        <div className="text-xs text-zinc-500">Load finished — no active tracking link.</div>
      )}
    </div>
  );
}
