"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

type Email = { to: string | null; subject: string; body: string; attachment: string | null; mailbox?: string };

/** An email to a customer: read it here, then save it in Gmail Drafts. ABN never sends it. */
export function CustomerEmail({ kind, id, label }: { kind: "invoice" | "portal"; id: number; label: string }) {
  const [mail, setMail] = useState<Email | null>(null);
  const [msg, setMsg] = useState<{ error?: string; saved?: string }>({});
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function call(save: boolean) {
    setBusy(true);
    setMsg({});
    try {
      const res = await fetch(save ? "/api/finance/customer-email" : `/api/finance/customer-email?kind=${kind}&id=${id}`,
        save ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, id }) } : undefined);
      const j = await res.json();
      if (!res.ok) setMsg({ error: j.error ?? "That didn’t work." });
      else {
        setMail(j);
        if (save) { setMsg({ saved: j.mailbox ?? "the company mailbox" }); router.refresh(); }
      }
    } catch {
      setMsg({ error: "No connection. Try again." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button type="button" disabled={busy} onClick={() => call(false)}>{busy && !mail ? "Writing…" : label}</button>
      <div aria-live="polite">
        {msg.error && <div className="error small mt">{msg.error}</div>}
        {msg.saved && <div className="success small mt">Saved in Drafts of {msg.saved}. Open Gmail, read it and press Send.</div>}
      </div>
      {mail && (
        <div className="mt small">
          <dl className="kv small"><dt>To</dt><dd>{mail.to ?? <span className="neg">This customer has no email address. Type it in Gmail.</span>}</dd><dt>Subject</dt><dd>{mail.subject}</dd>{mail.attachment && <><dt>Attached</dt><dd>{mail.attachment}</dd></>}</dl>
          <div className="mt" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", border: "1px solid var(--line)", borderRadius: 6, padding: 10 }}>{mail.body}</div>
          {!msg.saved && <button type="button" className="primary mt" disabled={busy} onClick={() => call(true)}>{busy ? "Saving…" : "Save to Gmail Drafts"}</button>}
          <p className="faint mt">ABN doesn’t send it.</p>
        </div>
      )}
    </div>
  );
}
