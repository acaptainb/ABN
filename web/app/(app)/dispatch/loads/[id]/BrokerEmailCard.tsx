"use client";
import { useRef, useState } from "react";

const KINDS = [["status", "Status update"], ["late", "Running late"], ["detention", "Detention"], ["pod", "Send the POD"]] as const;
type Email = { to: string | null; subject: string; body: string; reply: boolean; warning: string | null; attachment: string | null; mailbox?: string };

/** Emails to the broker, written from ABN's records. ABN only puts them in Gmail Drafts; a person reads and sends them. */
export function BrokerEmailCard({ loadId, canSave }: { loadId: number; canSave: boolean }) {
  const [kind, setKind] = useState<string | null>(null);
  const [mail, setMail] = useState<Email | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedTo, setSavedTo] = useState<string | null>(null);
  const latest = useRef(0);   // a slow answer for one button must not show under another

  async function call(k: string, save: boolean) {
    const n = ++latest.current;
    setBusy(true); setError(null); setSavedTo(null);
    if (!save) { setKind(k); setMail(null); }
    try {
      const res = await fetch(save ? "/api/inbox/broker-email" : `/api/inbox/broker-email?load_id=${loadId}&kind=${k}`,
        save ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ load_id: loadId, kind: k }) } : undefined);
      const j = await res.json();
      if (n !== latest.current) return;
      if (!res.ok) setError(j.error ?? "That didn't work.");
      else { setMail(j); if (save) setSavedTo(j.mailbox ?? "the company mailbox"); }
    } catch {
      if (n === latest.current) setError("No connection. Try again.");
    } finally {
      if (n === latest.current) setBusy(false);
    }
  }

  return (
    <div className="panel">
      <h2>Email the broker</h2>
      <div className="row mt" style={{ flexWrap: "wrap" }}>
        {KINDS.map(([k, label]) => <button key={k} type="button" className={`small ${kind === k ? "primary" : ""}`} disabled={busy} onClick={() => call(k, false)}>{label}</button>)}
      </div>
      <div aria-live="polite">
        {busy && <p className="muted small mt">{mail ? "Saving…" : "Writing…"}</p>}
        {error && <div className="error small mt">{error}</div>}
        {savedTo && <div className="success small mt">Saved in Drafts of {savedTo}. Open Gmail, read it and press Send.</div>}
      </div>
      {mail && (
        <div className="mt">
          {mail.warning && <div className="error small" style={{ marginBottom: 10 }}>{mail.warning}</div>}
          <dl className="kv small">
            <dt>To</dt><dd>{mail.to ?? <span className="neg">This customer has no email address. Add it to the customer, or type it in Gmail.</span>}</dd>
            <dt>Subject</dt><dd>{mail.subject}{mail.reply && <span className="faint"> · goes as a reply to the rate confirmation email</span>}</dd>
            {mail.attachment && <><dt>Attached</dt><dd>{mail.attachment}</dd></>}
          </dl>
          <div className="small mt" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", border: "1px solid var(--line)", borderRadius: 8, padding: 10 }}>{mail.body}</div>
          {canSave && !savedTo && <button type="button" className="primary mt" disabled={busy} onClick={() => call(kind!, true)}>Save to Gmail Drafts</button>}
          <p className="small faint mt">ABN doesn&apos;t send it.</p>
        </div>
      )}
    </div>
  );
}
