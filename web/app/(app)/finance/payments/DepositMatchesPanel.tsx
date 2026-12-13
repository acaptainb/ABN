"use client";

import * as React from "react";
import Link from "next/link";
import { Sparkles, Check, AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { confirmDepositMatch } from "../actions";

type ProposalInvoice = {
  invoice_id: number;
  invoice_number: string;
  balance_cents: number;
};

type Proposal = {
  customer_id: number;
  customer: string;
  confidence: "high" | "medium" | "low";
  named_in_bank_text?: boolean;
  invoices: ProposalInvoice[];
  invoice_total_cents: number;
  difference_cents: number;
  other_matches: number;
};

type DepositMatch = {
  bank_tx_id: number;
  posted_date: string;
  amount_cents: number;
  description: string;
  proposals: Proposal[];
};

type MatchResponse = {
  deposits_checked: number;
  matches: DepositMatch[];
};

function usd(cents: number) {
  const neg = cents < 0;
  const abs = Math.abs(cents) / 100;
  return `${neg ? "-" : ""}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function DepositMatchesPanel({ canEdit }: { canEdit: boolean }) {
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [data, setData] = React.useState<MatchResponse | null>(null);

  async function scan() {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/insights/deposit-matches", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed to match deposits");
      setData(j);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load suggestions");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-head">
        <div>
          <h2>Suggested bank deposit matches</h2>
          <p className="small muted">
            Finds unlinked bank deposits whose total matches open customer invoices within $30 (factoring/wire fees). Proposals only — confirm to record.
          </p>
        </div>
        <button type="button" onClick={scan} disabled={loading} className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
          {loading ? "Scanning…" : data ? "Refresh suggestions" : "Find deposit matches"}
        </button>
      </div>

      {error && (
        <div className="error mt flex items-center gap-2 text-xs">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {data && (
        <div className="mt space-y-3">
          <div className="text-xs text-zinc-400">
            Checked <span className="font-mono text-zinc-200">{data.deposits_checked}</span> unlinked deposits ·{" "}
            <span className="font-mono text-zinc-200">{data.matches.length}</span> with invoice proposals
          </div>

          {data.matches.length === 0 ? (
            <div className="rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 text-xs text-zinc-400">
              No unlinked bank deposits match open sent invoices right now.
            </div>
          ) : (
            <div className="space-y-2.5">
              {data.matches.map((m) => {
                const day = String(m.posted_date).slice(0, 10);
                return (
                  <div key={m.bank_tx_id} className="rounded-md border border-[#27272A] bg-[#09090B] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#27272A] pb-2">
                      <div className="min-w-0">
                        <span className="font-mono text-xs text-zinc-400">#{m.bank_tx_id} · {day}</span>
                        <div className="truncate text-sm font-medium text-zinc-100">{m.description || "Bank deposit"}</div>
                      </div>
                      <div className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                        {usd(m.amount_cents)}
                      </div>
                    </div>

                    <div className="mt-2 space-y-2">
                      {m.proposals.map((p, idx) => {
                        const variant = p.confidence === "high" ? "emerald" : p.confidence === "medium" ? "amber" : "neutral";
                        return (
                          <div
                            key={`${m.bank_tx_id}-${p.customer_id}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-3 rounded border border-[#27272A]/80 bg-[#111114] px-3 py-2"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-medium text-zinc-100">{p.customer}</span>
                                <Badge variant={variant}>{p.confidence} confidence</Badge>
                                {p.difference_cents !== 0 && (
                                  <span className="font-mono text-[11px] text-amber-300">
                                    diff {p.difference_cents > 0 ? `+${usd(p.difference_cents)}` : usd(p.difference_cents)} (fee/short)
                                  </span>
                                )}
                                {p.other_matches > 0 && (
                                  <span className="text-[11px] text-zinc-500">+{p.other_matches} other combinations</span>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-1.5 text-xs text-zinc-400">
                                {p.invoices.map((inv) => (
                                  <Link
                                    key={inv.invoice_id}
                                    href={`/finance/invoices/${inv.invoice_id}`}
                                    className="rounded border border-[#27272A] bg-[#09090B] px-1.5 py-0.5 font-mono text-[11px] text-zinc-200 hover:border-zinc-500"
                                  >
                                    {inv.invoice_number} ({usd(inv.balance_cents)})
                                  </Link>
                                ))}
                                <span className="self-center font-mono text-[11px] text-zinc-400">
                                  = {usd(p.invoice_total_cents)}
                                </span>
                              </div>
                            </div>

                            {canEdit && (
                              <form action={confirmDepositMatch}>
                                <input type="hidden" name="bank_tx_id" value={m.bank_tx_id} />
                                <input type="hidden" name="customer_id" value={p.customer_id} />
                                <input type="hidden" name="received_on" value={day} />
                                <input type="hidden" name="amount_cents" value={m.amount_cents} />
                                <input type="hidden" name="difference_cents" value={p.difference_cents} />
                                <input type="hidden" name="invoice_ids" value={p.invoices.map((i) => i.invoice_id).join(",")} />
                                <button className="primary inline-flex items-center gap-1 text-xs">
                                  <Check className="h-3.5 w-3.5" /> Confirm &amp; apply
                                </button>
                              </form>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
