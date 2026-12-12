"use client";
import { useState } from "react";

/** Month summary written by the local AI from figures ABN computed — every number is checked. */
export function Summary({ enabled }: { enabled: boolean }) {
  const [state, setState] = useState<{ loading?: boolean; text?: string; verified?: boolean; unverified?: string[]; error?: string; model?: string }>({});
  const go = async () => {
    setState({ loading: true });
    const r = await fetch("/api/insights/summary", { method: "POST" });
    const j = await r.json().catch(() => ({ error: "No answer" }));
    setState(r.ok ? { text: j.summary, verified: j.verified, unverified: j.unverified, model: j.model } : { error: j.error ?? "Failed" });
  };
  if (!enabled) return <p className="small muted">Set up the local AI (OLLAMA_MODEL) to get a written summary. All the figures on this page work without it.</p>;
  return (
    <div className="stack">
      <div className="row"><button className="primary" onClick={go} disabled={state.loading}>{state.loading ? "Writing… (local AI, about a minute)" : "Write this month's summary"}</button></div>
      {state.error && <div className="error small">{state.error}</div>}
      {state.text && (
        <div className="panel" style={{ background: "rgba(79,155,255,.05)" }}>
          <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>{state.text}</div>
          <div className="small mt">{state.verified ? <span className="badge ok">every number checked against ABN&apos;s figures</span>
            : <span className="badge warn">not matched: {state.unverified?.join(", ")}</span>} <span className="faint">· {state.model} on this server</span></div>
        </div>
      )}
    </div>
  );
}
