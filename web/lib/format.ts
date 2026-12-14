// Display helpers. Money is integer cents everywhere; only formatting turns it into dollars.

export function money(cents: number | null | undefined, opts: { sign?: boolean; compact?: boolean } = {}): string {
  if (cents == null || Number.isNaN(cents)) return "—";
  const dollars = cents / 100;
  const abs = Math.abs(dollars);
  let s: string;
  if (opts.compact && abs >= 1000) {
    s = abs >= 1_000_000 ? `$${(abs / 1_000_000).toFixed(2)}M` : `$${(abs / 1000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
  } else {
    s = abs.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: abs >= 1000 ? 0 : 2 });
  }
  if (dollars < 0) return `−${s}`;
  return opts.sign && dollars > 0 ? `+${s}` : s;
}

export function moneyExact(cents: number | null | undefined): string {
  if (cents == null) return "—";
  const s = (Math.abs(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return cents < 0 ? `−${s}` : s;
}

export function num(n: number | null | undefined, digits = 0): string {
  if (n == null || Number.isNaN(n)) return "—";
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n.toFixed(digits)}%`;
}

export function date(d: string | Date | null | undefined): string {
  if (!d) return "—";
  const v = typeof d === "string" ? new Date(d.length === 10 ? d + "T12:00:00" : d) : d;
  return v.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// Default company time zone for operational times (appointments, arrivals). Overridable via settings.timezone.
export const TZ = "America/Chicago";

function safeTz(tz?: string): string {
  const candidate = tz || TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return TZ;
  }
}

export function dateTime(d: string | Date | null | undefined, tz?: string): string {
  if (!d) return "—";
  const v = typeof d === "string" ? new Date(d) : d;
  return v.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: safeTz(tz) });
}

export function timeOnly(d: string | Date | null | undefined, tz?: string): string {
  if (!d) return "";
  const v = typeof d === "string" ? new Date(d) : d;
  return v.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: safeTz(tz) });
}

/** Value for <input type="datetime-local"> in the company time zone. */
export function toLocalInput(d: string | Date | null | undefined, tz?: string): string {
  if (!d) return "";
  const v = typeof d === "string" ? new Date(d) : d;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: safeTz(tz), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(v);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}

export function monthLabel(m: string): string {
  return new Date(m + "T12:00:00").toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/** 'YYYY-MM' → first day 'YYYY-MM-01'. Defaults to last full month before today's month if today is in the first week. */
export function resolveMonth(m?: string | null): string {
  if (m && /^\d{4}-\d{2}$/.test(m)) {
    const [y, mm] = m.split("-").map(Number);
    if (y >= 1900 && y <= 2999 && mm >= 1 && mm <= 12) return `${m}-01`;
  }
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

export function signClass(cents: number | null | undefined): string {
  if (cents == null || cents === 0) return "";
  return cents < 0 ? "neg" : "pos";
}

export function cls(...xs: (string | false | null | undefined)[]) {
  return xs.filter(Boolean).join(" ");
}

export function mcNumber(raw: string | null | undefined): string | null {
  const clean = (raw ?? "").trim().replace(/^(?:mc[\s#:-]*)+/i, "");
  return clean ? `MC ${clean}` : null;
}
