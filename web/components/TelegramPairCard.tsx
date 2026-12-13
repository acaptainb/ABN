"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";

export type TelegramLinkRow = {
  id: number;
  username: string | null;
  first_name: string | null;
  language: string;
  linked_at: string;
  last_seen_at: string | null;
};

export function TelegramPairCard({
  links,
  personId,
  canManage = true,
  createOfficeCode,
  unlinkOffice,
}: {
  links: TelegramLinkRow[];
  personId?: number;
  canManage?: boolean;
  createOfficeCode?: (personId: number) => Promise<{ code?: string; expires_at?: string; error?: string }>;
  unlinkOffice?: (personId: number, linkId: number) => Promise<{ error?: string }>;
}) {
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [generated, setGenerated] = React.useState<{ code: string; expires_at: string } | null>(null);
  const router = useRouter();

  const onGenerate = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (personId && createOfficeCode) {
        const res = await createOfficeCode(personId);
        if (res.error || !res.code) setErr(res.error ?? "Could not generate code");
        else setGenerated({ code: res.code, expires_at: res.expires_at ?? "" });
      } else {
        const r = await fetch("/api/portal/telegram", { method: "POST" });
        const j = await r.json();
        if (!r.ok) setErr(j.error ?? "Could not generate code");
        else setGenerated(j);
      }
    } catch {
      setErr("Network error generating code");
    } finally {
      setBusy(false);
    }
  };

  const onUnlink = async (linkId: number) => {
    setBusy(true);
    setErr(null);
    try {
      if (personId && unlinkOffice) {
        const res = await unlinkOffice(personId, linkId);
        if (res.error) setErr(res.error);
        else router.refresh();
      } else {
        const r = await fetch("/api/portal/telegram", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ linkId }),
        });
        if (!r.ok) setErr("Could not unlink Telegram");
        else router.refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel space-y-3">
      <div className="panel-head mb-0">
        <h2>Telegram Bot Pairing</h2>
        {links.length > 0 ? <Badge variant="emerald">Linked</Badge> : <Badge variant="neutral">Not linked</Badge>}
      </div>
      <p className="text-xs text-zinc-400">
        Link your private Telegram chat for load cards, 1-tap stop confirmations, and BOL/POD photo uploads.
      </p>

      {links.length > 0 && (
        <div className="divide-y divide-[#27272A] rounded-md border border-[#27272A] bg-[#09090B]">
          {links.map((l) => (
            <div key={l.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
              <div>
                <div className="font-medium text-zinc-100">
                  {l.first_name ?? "Telegram User"} {l.username ? <span className="font-mono text-zinc-400">@{l.username}</span> : null}
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  lang: {l.language.toUpperCase()} · linked {l.linked_at.slice(0, 10)}
                  {l.last_seen_at ? ` · last ${l.last_seen_at.slice(0, 10)}` : ""}
                </div>
              </div>
              {canManage && (
                <button type="button" className="small danger" disabled={busy} onClick={() => void onUnlink(l.id)}>
                  Unlink
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {generated && (
        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3 text-center space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-emerald-400">One-time 6-digit pairing code (15 min)</div>
          <div className="font-mono text-2xl font-bold tracking-[0.25em] text-zinc-50">{generated.code}</div>
          <div className="text-[11px] text-zinc-400">
            Send <span className="font-mono text-zinc-200">/start {generated.code}</span> to the ABN Telegram bot in a private chat.
          </div>
        </div>
      )}

      {err && <div className="error small">{err}</div>}

      {canManage && (
        <button type="button" className="primary small" disabled={busy} onClick={() => void onGenerate()}>
          {busy ? "Generating…" : generated ? "Generate new 6-digit code" : "Generate 6-digit pairing code"}
        </button>
      )}
    </div>
  );
}
