"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { FileDown, ChevronDown, ChevronRight } from "lucide-react";

type ReportSection = {
  title: string;
  note?: string | null;
  head?: string[];
  rows?: unknown[][];
  links?: (string | null)[];
};

export type ScheduledReportRow = {
  id: number;
  kind: string;
  period_start: string;
  period_end: string;
  title: string;
  summary: string;
  content: { sections?: ReportSection[] } | null;
  created_at: string;
};

const KIND_META: Record<string, { label: string; variant: "sky" | "emerald" | "amber" | "neutral" }> = {
  ops_daily: { label: "Daily Ops", variant: "sky" },
  week_money: { label: "Weekly Money", variant: "emerald" },
  month_close: { label: "Month Close", variant: "amber" },
  ifta: { label: "IFTA Quarter", variant: "neutral" },
};

export function ScheduledReportsPanel({ rows }: { rows: ScheduledReportRow[] }) {
  const [openId, setOpenId] = React.useState<number | null>(rows[0]?.id ?? null);

  if (rows.length === 0) {
    return (
      <div className="empty">
        <b>No scheduled reports yet</b>
        The background worker writes daily ops, weekly money, month-close checklists, and quarterly IFTA summaries automatically.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {rows.map((r) => {
        const meta = KIND_META[r.kind] ?? { label: r.kind, variant: "neutral" as const };
        const isOpen = openId === r.id;
        const sections = r.content?.sections ?? [];
        return (
          <div key={r.id} className="rounded-lg border border-[#27272A] bg-[#09090B] overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[#111114]">
              <button
                type="button"
                onClick={() => setOpenId(isOpen ? null : r.id)}
                className="flex flex-1 min-w-[240px] items-start gap-2 text-left border-0 bg-transparent p-0 hover:bg-transparent"
              >
                {isOpen ? <ChevronDown className="h-4 w-4 mt-0.5 text-zinc-400 shrink-0" /> : <ChevronRight className="h-4 w-4 mt-0.5 text-zinc-400 shrink-0" />}
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                    <span className="font-medium text-zinc-100">{r.title}</span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      {r.period_start === r.period_end ? r.period_start : `${r.period_start} → ${r.period_end}`}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-400">{r.summary}</div>
                </div>
              </button>
              <a
                href={`/api/insights/report?id=${r.id}`}
                target="_blank"
                rel="noreferrer"
                className="btn small inline-flex items-center gap-1"
              >
                <FileDown className="h-3.5 w-3.5" /> PDF
              </a>
            </div>

            {isOpen && sections.length > 0 && (
              <div className="p-4 space-y-4 border-t border-[#27272A]">
                {sections.map((sec, sIdx) => (
                  <div key={sIdx} className="space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">{sec.title}</h3>
                      {sec.note && <span className="text-[11px] text-zinc-500">{sec.note}</span>}
                    </div>
                    {sec.rows && sec.rows.length > 0 ? (
                      <div className="table-wrap">
                        <table>
                          {sec.head && sec.head.length > 0 && (
                            <thead>
                              <tr>
                                {sec.head.map((h, hIdx) => (
                                  <th key={hIdx}>{h}</th>
                                ))}
                              </tr>
                            </thead>
                          )}
                          <tbody>
                            {sec.rows.map((cells, rIdx) => {
                              const link = sec.links?.[rIdx];
                              return (
                                <tr key={rIdx}>
                                  {cells.map((cell, cIdx) => {
                                    const txt = cell == null ? "—" : String(cell);
                                    return (
                                      <td key={cIdx} className="small">
                                        {cIdx === 0 && link && link.startsWith("/") ? (
                                          <Link href={link} className="text-blue-400 hover:underline font-medium">
                                            {txt}
                                          </Link>
                                        ) : (
                                          txt
                                        )}
                                      </td>
                                    );
                                  })}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="text-xs text-zinc-500">Nothing to report in this section.</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
