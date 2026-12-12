// Number check: every figure in an AI answer must be traceable to the data it looked up.
// Money in the data is integer cents; answers use dollars, often rounded ($1,234 / $1.2K / $1.23M).

/** All numeric values found anywhere in tool results (plus cents → dollars). */
export function knownNumbers(results: unknown[]): number[] {
  const out = new Set<number>();
  const walk = (v: unknown, key = "") => {
    if (v == null) return;
    if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()))) {
      const n = Number(v);
      out.add(n);
      out.add(Math.abs(n));
      // money is stored in cents; queries may rename the column (sum(...) as total), so whole numbers also count in dollars
      if (key.endsWith("_cents") || (Number.isInteger(n) && Math.abs(n) >= 100)) { out.add(n / 100); out.add(Math.abs(n) / 100); }
      return;
    }
    if (typeof v === "string") {
      for (const m of v.matchAll(/-?\d[\d,]*(\.\d+)?/g)) out.add(Number(m[0].replace(/,/g, "")));
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => walk(x, key));
    if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, k);
  };
  results.forEach((r) => walk(r));
  return [...out].filter((n) => Number.isFinite(n));
}

type Claim = { text: string; value: number; scale: number };

/** Numbers in the answer that matter: money, percentages, and multi-digit quantities. Dates and IDs are skipped. */
export function claims(answer: string): Claim[] {
  const out: Claim[] = [];
  const cleaned = answer
    .replace(/\b(19|20)\d{2}-\d{2}-\d{2}\b/g, " ")                       // ISO dates
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}(, \d{4})?/gi, " ") // Month 12, 2026
    .replace(/\b(19|20)\d{2}\b(?!\s*%)/g, " ")                             // bare years
    .replace(/\b(Q[1-4]|#|No\.|INV-|DM|TEST-)[\w-]*\d+/gi, " ");           // quarters, ids
  const re = /(\$)?\s?(-?\d[\d,]*(?:\.\d+)?)\s?([KkMm](?![a-z]))?\s?(%)?/g;
  for (const m of cleaned.matchAll(re)) {
    const [, dollar, num, suffix, pct] = m;
    const raw = Number(num.replace(/,/g, ""));
    if (!Number.isFinite(raw)) continue;
    const isMoney = Boolean(dollar), isPct = Boolean(pct);
    const digits = num.replace(/[^\d]/g, "").length;
    if (!isMoney && !isPct && digits < 3) continue;          // small counts like "3 trucks" are fine
    const mult = suffix ? (suffix.toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
    const decimals = (num.split(".")[1] ?? "").length;
    out.push({ text: m[0].trim(), value: raw * mult, scale: suffix ? mult * Math.pow(10, -decimals) : Math.pow(10, -decimals) });
  }
  return out;
}

/** A claim matches when some known value rounds to it at the precision it was written with. */
export function verify(answer: string, results: unknown[]): { ok: boolean; unverified: string[] } {
  const known = knownNumbers(results);
  const bad: string[] = [];
  for (const c of claims(answer)) {
    const tol = Math.max(c.scale / 2, 0.005) + 1e-9;
    const hit = known.some((k) => Math.abs(Math.abs(k) - Math.abs(c.value)) <= tol || Math.abs(Math.abs(k) - Math.abs(c.value)) <= Math.abs(c.value) * 1e-9);
    if (!hit) bad.push(c.text);
  }
  return { ok: bad.length === 0, unverified: [...new Set(bad)] };
}
