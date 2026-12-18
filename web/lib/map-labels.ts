const TRUCK_COLORS = [
  "#22C55E", "#38BDF8", "#F59E0B", "#A78BFA", "#FB7185", "#2DD4BF", "#F472B6", "#FACC15",
  "#60A5FA", "#C084FC", "#34D399", "#FB923C", "#E879F9", "#4ADE80", "#67E8F9", "#F87171",
  "#A3E635", "#818CF8",
];

export function truckColor(unit: string): string {
  let n = 0;
  for (const ch of unit) n = (n * 33 + ch.charCodeAt(0)) >>> 0;
  return TRUCK_COLORS[n % TRUCK_COLORS.length];
}

export function dwellLabel(mins: number): string {
  if (!Number.isFinite(mins)) return "—";
  const sign = mins < 0 ? "−" : "";
  const whole = Math.abs(Math.round(mins));
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  return sign + (h > 0 ? `${h}h ${m}m` : `${m}m`);
}

/** live: under 2 minutes. minutes: still inside the 30-minute silent window. last_seen: older than that. */
export function positionFreshness(ageMin: number | null): "none" | "live" | "minutes" | "last_seen" {
  if (ageMin == null || !Number.isFinite(ageMin) || ageMin < 0) return "none";
  if (ageMin < 2) return "live";
  if (ageMin < 30) return "minutes";
  return "last_seen";
}

export function positionFreshnessText(ageMin: number | null): string {
  const kind = positionFreshness(ageMin);
  if (kind === "none") return "no position";
  if (kind === "live") return "live";
  const mins = Math.round(ageMin ?? 0);
  if (kind === "minutes") return `${mins}m ago`;
  const h = Math.floor(mins / 60);
  return h > 0 ? `last seen ${h}h` : `last seen ${mins}m`;
}
