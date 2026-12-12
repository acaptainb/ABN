"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { IconShieldCheck, IconAlertTriangle, IconSend } from "@tabler/icons-react";

export type Msg = {
  id?: number; role: "user" | "assistant"; content: string;
  tool_calls?: { name: string; purpose?: string; rows: number; error?: boolean }[];
  sources?: { label: string; href: string }[];
  verified?: boolean | null; unverified?: string[];
};

const EXAMPLES = [
  "How much revenue did we make last month, by company?",
  "Which truck had the lowest profit per mile this month?",
  "Which invoices are overdue and by how much?",
  "Which registrations, insurance or medical cards expire in the next 30 days?",
  "How much do we owe each driver in open settlements?",
  "Show the five most expensive repairs this year.",
];

export function Chat({ conversationId, initial }: { conversationId: number | null; initial: Msg[] }) {
  const [msgs, setMsgs] = useState<Msg[]>(initial);
  const [conv, setConv] = useState<number | null>(conversationId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const router = useRouter();
  useEffect(() => end.current?.scrollIntoView({ behavior: "smooth" }), [msgs, busy]);

  async function send(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    setErr(null); setBusy(true); setText("");
    setMsgs((m) => [...m, { role: "user", content: question }]);
    try {
      const r = await fetch("/api/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question, conversation_id: conv }) });
      const j = await r.json();
      if (j.conversation_id && j.conversation_id !== conv) { setConv(j.conversation_id); router.replace(`/ai?c=${j.conversation_id}`, { scroll: false }); }
      if (!r.ok) throw new Error(j.error ?? "Something went wrong");
      setMsgs((m) => [...m, { role: "assistant", content: j.answer, tool_calls: j.toolCalls, sources: j.sources, verified: j.verified, unverified: j.unverified }]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", minHeight: "60vh" }}>
      <div className="stack" style={{ flex: 1, gap: 14 }}>
        {msgs.length === 0 && (
          <div>
            <p className="muted">Ask about your company in plain words. Try:</p>
            <div className="row" style={{ gap: 8 }}>{EXAMPLES.map((x) => <button key={x} className="small" onClick={() => send(x)}>{x}</button>)}</div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} style={{ alignSelf: m.role === "user" ? "flex-end" : "stretch", maxWidth: m.role === "user" ? "80%" : "100%" }}>
            {m.role === "user" ? (
              <div style={{ background: "var(--accent-soft)", border: "1px solid rgba(61,139,255,.25)", borderRadius: 12, padding: "8px 12px" }}>{m.content}</div>
            ) : (
              <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, background: "rgba(8,18,38,.5)" }}>
                <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>{m.content}</div>
                <div className="row small mt" style={{ gap: 8 }}>
                  {m.verified ? <span className="badge ok"><IconShieldCheck size={13} /> numbers checked against your data</span>
                    : m.verified === false ? <span className="badge warn" title={`Not found in the data: ${(m.unverified ?? []).join(", ")}`}><IconAlertTriangle size={13} /> unverified: {(m.unverified ?? []).join(", ")}</span> : null}
                  {(m.sources ?? []).map((s) => <a key={s.href} href={s.href} className="badge info">{s.label}</a>)}
                </div>
                {!!m.tool_calls?.length && (
                  <details className="small mt"><summary className="muted" style={{ cursor: "pointer" }}>What it looked up ({m.tool_calls.length})</summary>
                    <ul className="muted" style={{ margin: "6px 0 0 16px" }}>{m.tool_calls.map((t, k) => <li key={k}>{t.purpose ?? t.name} — {t.error ? "failed" : `${t.rows} row${t.rows === 1 ? "" : "s"}`}</li>)}</ul>
                  </details>
                )}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="muted small"><span className="badge live">looking it up…</span> this can take up to a minute for bigger questions</div>}
        {err && <div className="error small">{err}</div>}
        <div ref={end} />
      </div>
      <form className="row mt" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask ABN AI…" aria-label="Question" style={{ flex: 1 }} disabled={busy} />
        <button className="primary" disabled={busy || !text.trim()} aria-label="Send"><IconSend size={16} /></button>
      </form>
    </div>
  );
}
