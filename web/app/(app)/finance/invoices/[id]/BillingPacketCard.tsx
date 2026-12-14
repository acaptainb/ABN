"use client";

import * as React from "react";
import { FileDown, MailPlus, AlertTriangle, CheckCircle2 } from "lucide-react";

type DraftResult = {
  draft?: string | null;
  mailbox?: string | null;
  to?: string | null;
  missing?: string[];
};

export function BillingPacketCard({
  invoiceId,
  invoiceNumber,
  canEdit,
}: {
  invoiceId: number;
  invoiceNumber: string;
  canEdit: boolean;
}) {
  const [busyPdf, setBusyPdf] = React.useState(false);
  const [busyDraft, setBusyDraft] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState<string[] | null>(null);
  const [draftRes, setDraftRes] = React.useState<DraftResult | null>(null);

  async function downloadPacket() {
    setBusyPdf(true);
    setError(null);
    try {
      const r = await fetch(`/api/inbox/billing-packet?invoice_id=${invoiceId}`, { cache: "no-store" });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error ?? "Could not build billing packet PDF");
      }
      const xMissing = r.headers.get("x-missing");
      const list = xMissing ? decodeURIComponent(xMissing).split("; ").map((s) => s.trim()).filter(Boolean) : [];
      setMissing(list);
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${invoiceNumber.replace(/[^\w.-]/g, "_")}_packet.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to build billing packet");
    } finally {
      setBusyPdf(false);
    }
  }

  async function saveGmailDraft() {
    setBusyDraft(true);
    setError(null);
    try {
      const r = await fetch("/api/inbox/billing-packet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ invoice_id: invoiceId }),
      });
      const j = (await r.json().catch(() => ({}))) as DraftResult & { error?: string };
      if (!r.ok) throw new Error(j.error ?? "Failed to create Gmail draft");
      setDraftRes(j);
      setMissing(Array.isArray(j.missing) ? j.missing : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create Gmail draft");
    } finally {
      setBusyDraft(false);
    }
  }

  return (
    <div className="panel space-y-3">
      <div>
        <h2>Billing packet</h2>
        <p className="muted small">
          Merges invoice + rate confirmation + signed POD + lumper receipts into one PDF. Gmail button saves a draft only (never auto-sends).
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={downloadPacket}
          disabled={busyPdf || busyDraft}
          className="inline-flex items-center gap-1.5"
        >
          <FileDown className="h-3.5 w-3.5" />
          {busyPdf ? "Building PDF…" : "Download Billing Packet PDF"}
        </button>

        {canEdit && (
          <button
            type="button"
            onClick={saveGmailDraft}
            disabled={busyPdf || busyDraft}
            className="primary inline-flex items-center gap-1.5"
          >
            <MailPlus className="h-3.5 w-3.5" />
            {busyDraft ? "Saving draft…" : "Save Gmail Draft"}
          </button>
        )}
      </div>

      {error && (
        <div className="error flex items-center gap-2 text-xs">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {draftRes && (
        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-200 space-y-1">
          <div className="flex items-center gap-1.5 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            Gmail draft saved {draftRes.draft ? `(#${draftRes.draft})` : ""} — review and send in Gmail.
          </div>
          <div className="font-mono text-[11px] text-emerald-300/90">
            Mailbox: {draftRes.mailbox ?? "company mailbox"} → To: {draftRes.to ?? "broker on file"}
          </div>
        </div>
      )}

      {missing && missing.length > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200 space-y-1">
          <div className="font-medium text-amber-300">Missing supporting papers ({missing.length}):</div>
          <ul className="list-disc pl-4 text-amber-200/90">
            {missing.map((m, idx) => (
              <li key={idx}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {missing && missing.length === 0 && (
        <div className="text-xs text-emerald-400">All required supporting documents were included in the packet.</div>
      )}
    </div>
  );
}
