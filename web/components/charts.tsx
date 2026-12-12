import { money } from "@/lib/format";

export type Step = { label: string; value: number; kind: "total" | "minus" | "plus" };

/** Gross → net waterfall. Costs step down in orange, recoveries step up in green. */
export function Waterfall({ steps, expected }: { steps: Step[]; expected?: number | null }) {
  const W = 760, H = 260, padL = 8, padR = 8, top = 18, bottom = 52;
  const n = steps.length;
  const slot = (W - padL - padR) / n;
  const bw = Math.min(56, slot * 0.62);
  const bars: (Step & { from: number; to: number })[] = [];
  for (const s of steps) {
    const prev = bars.length ? bars[bars.length - 1].to : 0;
    const from = s.kind === "total" ? 0 : prev;
    const to = s.kind === "total" ? s.value : s.kind === "minus" ? prev - s.value : prev + s.value;
    bars.push({ ...s, from, to });
  }
  const vals = bars.flatMap((b) => [b.from, b.to]).concat(expected ?? 0, 0);
  const max = Math.max(...vals), min = Math.min(...vals);
  const span = max - min || 1;
  const y = (v: number) => top + ((max - v) / span) * (H - top - bottom);
  const color = (b: (typeof bars)[number], i: number) =>
    b.kind === "minus" ? "var(--loss)" : b.kind === "plus" ? "var(--profit)" : i === 0 ? "var(--accent)" : b.to >= 0 ? "var(--profit)" : "var(--loss)";

  if (bars.every((b) => b.value === 0)) {
    return <div className="empty"><b>No money in this month yet</b>Import Relay loads, fuel and bank files to fill the bridge.</div>;
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Gross to net bridge">
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="var(--line-2)" />
      {bars.map((b, i) => {
        const x = padL + i * slot + (slot - bw) / 2;
        const y1 = y(Math.max(b.from, b.to)), y2 = y(Math.min(b.from, b.to));
        const sign = b.kind === "minus" ? "−" : b.kind === "plus" ? "+" : "";
        return (
          <g key={b.label}>
            <title>{`${b.label}: ${sign}${money(Math.abs(b.value))}`}</title>
            <rect x={x} y={y1} width={bw} height={Math.max(2, y2 - y1)} rx={3} fill={color(b, i)} opacity={b.kind === "total" ? 1 : 0.85} />
            {i < bars.length - 1 && (
              <line x1={x + bw} x2={x + slot} y1={y(b.to)} y2={y(b.to)} stroke="var(--faint)" strokeDasharray="2 3" />
            )}
            <text x={x + bw / 2} y={y1 - 5} textAnchor="middle" fontSize="11" fill="var(--text)" style={{ fontVariantNumeric: "tabular-nums" }}>
              {sign}{money(Math.abs(b.value), { compact: true })}
            </text>
            <text x={x + bw / 2} y={H - bottom + 16} textAnchor="middle" fontSize="11" fill="var(--muted)">
              {b.label.split(" ").map((w, k) => <tspan key={k} x={x + bw / 2} dy={k ? 13 : 0}>{w}</tspan>)}
            </text>
          </g>
        );
      })}
      {expected != null && (() => {
        const i = bars.length - 1, x = padL + i * slot + (slot - bw) / 2 - 4;
        const a = y(Math.max(0, expected)), b2 = y(Math.min(0, expected));
        return (
          <g>
            <title>{`Expected net: ${money(expected)}`}</title>
            <rect x={x} y={a} width={bw + 8} height={Math.max(2, b2 - a)} rx={4} fill="none" stroke="var(--text)" strokeDasharray="5 4" opacity={0.7} />
          </g>
        );
      })()}
    </svg>
  );
}

/** Simple horizontal bar list (values in cents or plain numbers). */
export function BarList({
  rows, format = (v: number) => money(v), max,
}: {
  rows: { label: React.ReactNode; value: number; color?: string; note?: React.ReactNode }[];
  format?: (v: number) => string;
  max?: number;
}) {
  const m = max ?? Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  return (
    <div className="stack" style={{ gap: 10 }}>
      {rows.map((r, i) => (
        <div key={i}>
          <div className="row" style={{ justifyContent: "space-between", fontSize: 13 }}>
            <span>{r.label}</span>
            <span className="num">{format(r.value)} {r.note}</span>
          </div>
          <div className="bar-track" style={{ marginTop: 4 }}>
            <div className="bar-fill" style={{ width: `${Math.min(100, (Math.abs(r.value) / m) * 100)}%`, background: r.color }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Tiny trend line for monthly series. */
export function Sparkline({ values, width = 120, height = 32 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <span className="faint small">—</span>;
  const max = Math.max(...values, 0), min = Math.min(...values, 0), span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * width},${height - ((v - min) / span) * height}`).join(" ");
  const last = values[values.length - 1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <line x1={0} x2={width} y1={height - ((0 - min) / span) * height} y2={height - ((0 - min) / span) * height} stroke="var(--line-2)" />
      <polyline points={pts} fill="none" stroke={last >= 0 ? "var(--profit)" : "var(--loss)"} strokeWidth={2} />
    </svg>
  );
}
