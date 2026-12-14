"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, AlertTriangle } from "lucide-react";

export type RevisionDiffRow = {
  field: string;
  old: unknown;
  new: unknown;
  key?: string | null;
  value?: unknown;
};

export function RevisionPanel({
  inboxId,
  existingLoadId,
  diffs,
  canAct,
}: {
  inboxId: number;
  existingLoadId?: number;
  diffs: RevisionDiffRow[];
  canAct: boolean;
}) {
  const router = useRouter();
  const selectableKeys = React.useMemo(
    () => diffs.map((d) => d.key).filter((k): k is string => Boolean(k)),
    [diffs],
  );
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set(selectableKeys));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [doneMsg, setDoneMsg] = React.useState<string | null>(null);

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function applySelected() {
    if (selected.size === 0) return;
    setBusy(true);
    setError(null);
    setDoneMsg(null);
    try {
      const r = await fetch(`/api/inbox/${inboxId}/revision`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ keys: Array.from(selected) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "Failed to apply revision");
      setDoneMsg(`Applied ${selected.size} change${selected.size === 1 ? "" : "s"} to the load.`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to apply revision");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel space-y-3" style={{ borderColor: "var(--med)" }}>
      <div className="panel-head">
        <div>
          <h2>Rate Con Revision Diff</h2>
          <p className="small muted">
            Select the fields to apply to the existing load instead of creating a duplicate.
          </p>
        </div>
        <span className="badge med">{diffs.length} change{diffs.length === 1 ? "" : "s"}</span>
      </div>

      {existingLoadId && (
        <div className="text-xs text-zinc-400">
          Target load:{" "}
          <Link href={`/dispatch/loads/${existingLoadId}`} className="underline text-zinc-200">
            Open load #{existingLoadId}
          </Link>
        </div>
      )}

      {error && (
        <div className="error flex items-center gap-2 text-xs">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {doneMsg && <div className="success text-xs">{doneMsg}</div>}

      <div className="divide-y divide-[#27272A]">
        {diffs.map((df, idx) => {
          const k = df.key ?? null;
          const checked = k ? selected.has(k) : false;
          return (
            <div key={idx} className="py-2.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 font-mono font-semibold text-zinc-200">
                  {canAct && k ? (
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(k)}
                    />
                  ) : null}
                  <span>{df.field}</span>
                </label>
                {!k && (
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-300">
                    Manual edit needed
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="rounded bg-rose-500/10 border border-rose-500/20 px-2 py-1 text-rose-300">
                  − {df.old == null ? "—" : String(df.old)}
                </div>
                <div className="rounded bg-emerald-500/10 border border-emerald-500/20 px-2 py-1 text-emerald-300">
                  + {df.new == null ? "—" : String(df.new)}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {canAct && selectableKeys.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-t border-[#27272A] pt-3">
          <span className="text-xs text-zinc-400">
            {selected.size} of {selectableKeys.length} auto-applicable change{selectableKeys.length === 1 ? "" : "s"} selected
          </span>
          <button
            type="button"
            className="primary inline-flex items-center gap-1.5"
            disabled={busy || selected.size === 0}
            onClick={applySelected}
          >
            <Check className="h-3.5 w-3.5" />
            {busy ? "Applying…" : "Apply selected revision"}
          </button>
        </div>
      )}
    </div>
  );
}
