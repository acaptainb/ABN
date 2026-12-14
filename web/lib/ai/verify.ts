// Answer check: every figure, date and reference number in an AI answer must be traceable
// to the data it looked up. Unit-aware: money is stored as integer cents (columns ending
// in _cents), while miles, odometers, gallons, years and counts are never divided by 100.

const UNIT_WORDS = /(mile|odometer|odo|year|gallon|gal$|mpg|count|^n$|qty|days?$|hours?|minutes?|weight|lbs|_id$|^id$|seq|unit|zip|phone|mc$|dot$)/i;
const MONEY_WORDS = /(cents|amount|revenue|cost|pay|total|net|gross|balance|profit|expense|fee|price|rate|usd|dollar|owed|paid|due|charge|income|spend)/i;

export type Known = { money: Set<number>; plain: Set<number>; text: string; dates: Set<string> };

const isoDay = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Everything the tools returned: money values in dollars, plain values as-is, all text, and every date. */
export function known(results: unknown[]): Known {
  const money = new Set<number>(), plain = new Set<number>(), dates = new Set<string>();
  const texts: string[] = [];
  const addDate = (s: string) => {
    for (const m of s.matchAll(/\b((?:19|20)\d{2})-(\d{2})-(\d{2})/g)) dates.add(isoDay(+m[1], +m[2], +m[3]));
    // as printed on papers: 12/14/2026 or December 14, 2026
    for (const m of s.matchAll(/\b(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})\b/g)) dates.add(isoDay(+m[3], +m[1], +m[2]));
    for (const x of dateClaims(s)) if (x.y) dates.add(isoDay(x.y, x.m, x.d));
  };
  const walk = (v: unknown, key = "") => {
    if (v == null) return;
    if (v instanceof Date) { addDate(v.toISOString()); return; }
    if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()))) {
      const n = Math.abs(Number(v));
      if (!Number.isFinite(n)) return;
      plain.add(n);
      if (/cents/i.test(key)) money.add(n / 100);                       // stored money → dollars
      else if (!UNIT_WORDS.test(key)) money.add(n);                     // already in dollars (e.g. sum(x)/100.0 as revenue)
      texts.push(String(v));
      return;
    }
    if (typeof v === "string") {
      texts.push(v);
      addDate(v);
      for (const m of v.matchAll(/-?\d[\d,]*(\.\d+)?/g)) {
        const n = Math.abs(Number(m[0].replace(/,/g, "")));
        plain.add(n);
        if (MONEY_WORDS.test(key) || /\$\s*$/.test(v.slice(0, m.index ?? 0))) money.add(n);
      }
      return;
    }
    if (typeof v === "boolean") return;
    if (Array.isArray(v)) { plain.add(v.length); return v.forEach((x) => walk(x, key)); }   // row counts are facts too
    if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, k);
  };
  results.forEach((r) => walk(r));
  return { money, plain, text: texts.join("\n").toLowerCase(), dates };
}

/** Kept for older callers: all values a number in an answer may match. */
export function knownNumbers(results: unknown[]): number[] {
  const k = known(results);
  return [...new Set([...k.money, ...k.plain])];
}

type Claim = { text: string; value: number; scale: number; kind: "money" | "percent" | "plain" };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const COUNT_NOUNS = "trucks?|loads?|drivers?|invoices?|stops?|alerts?|documents?|payments?|customers?|brokers?|fills?|settlements?|people|employees?|items?|records?|days?|weeks?|months?|times?";
const REF = /\b(?:INV-\d+|DM\d{4,}|[A-Z]{2,5}-\d{4,}|\d{3}-\d{7})\b/g;   // load / invoice / reference numbers

/** Numbers in the answer: money, percentages, quantities with 3+ digits, and small counts of things. */
export function claims(answer: string): Claim[] {
  const out: Claim[] = [];
  const cleaned = answer
    .replace(REF, " ")
    .replace(/\b(19|20)\d{2}-\d{2}-\d{2}(T[\d:.]+Z?)?\b/g, " ")
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}(?!\d)(st|nd|rd|th)?(, \d{4})?/gi, " ")   // "Nov 20", not "Nov 2026"
    .replace(/\b\d{1,2}:\d{2}\s?(AM|PM)?/gi, " ")                          // clock times
    .replace(/\b(19|20)\d{2}\b(?!\s*%)/g, " ")                             // bare years
    .replace(/\b(Q[1-4]|#|No\.|Truck|Unit)\s?[\w-]*\d+/gi, " ");           // quarters, truck/unit numbers (checked as references)
  const re = /(\$)?\s?(-?\d[\d,]*(?:\.\d+)?)\s?([KkMm](?![a-z]))?\s?(%)?(\s*(?:[a-z]+\s+)?(?:COUNTS)\b)?/g;
  const counted = new RegExp(re.source.replace("COUNTS", COUNT_NOUNS), "gi");
  for (const m of cleaned.matchAll(counted)) {
    const [, dollar, num, suffix, pct, noun] = m;
    const raw = Math.abs(Number(num.replace(/,/g, "")));
    if (!Number.isFinite(raw)) continue;
    const digits = num.replace(/[^\d]/g, "").length;
    const kind = dollar ? "money" : pct ? "percent" : "plain";
    if (kind === "plain" && digits < 3 && !noun) continue;               // bare small numbers ("top 5") aren't claims
    if (kind === "plain" && digits < 3 && raw <= 1) continue;             // "1 truck" / "0 loads" read naturally
    const mult = suffix ? (suffix.toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
    const decimals = (num.split(".")[1] ?? "").length;
    out.push({ text: m[0].trim(), value: raw * mult, scale: suffix ? mult * Math.pow(10, -decimals) : Math.pow(10, -decimals), kind });
  }
  return out;
}

/** Dates written in the answer ("2026-12-14", "Dec 14", "December 14, 2026") as month/day (+ year when given). */
export function dateClaims(answer: string): { text: string; y?: number; m: number; d: number }[] {
  const out: { text: string; y?: number; m: number; d: number }[] = [];
  for (const x of answer.matchAll(/\b((?:19|20)\d{2})-(\d{2})-(\d{2})\b/g)) out.push({ text: x[0], y: +x[1], m: +x[2], d: +x[3] });
  for (const x of answer.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{1,2})(?!\d)(?:st|nd|rd|th)?(?:, ((?:19|20)\d{2}))?/gi)) {
    out.push({ text: x[0], m: MONTHS.indexOf(x[1].slice(0, 3).toLowerCase()) + 1, d: +x[2], y: x[3] ? +x[3] : undefined });
  }
  return out;
}

/** "within the next 30 days" only repeats the question when the question said "30 days"; "30 days overdue" is still a claim. */
function dropAskedWindow(answer: string, question: string): string {
  const asked = new Set([...question.matchAll(/\b(\d{1,3})[\s-]+(day|week|month)/gi)].map((m) => `${m[1]} ${m[2].toLowerCase()}`));
  return answer.replace(/\b(?:(?:next|last|past|previous|coming|within(?: the)?)\s+(\d{1,3})[\s-]+(day|week|month)s?|(\d{1,3})-(day|week|month)\s+(?:window|period|range))\b/gi,
    (t, a, b, c, d) => (asked.has(`${a ?? c} ${String(b ?? d).toLowerCase()}`) ? " " : t));
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Quotes of five words or more; shorter ones are usually names or button labels. */
export function quotes(answer: string): string[] {
  return [...answer.matchAll(/["“]([^"“”\n]{15,600})["”]/g)].map((m) => m[1]).filter((t) => squash(t).split(" ").length >= 5);
}

/**
 * Check an answer. Long quotes must appear word for word in the data. A number matches when some known value of the same kind rounds to it at the
 * precision it was written with; dates must be in the data (or be today); reference numbers
 * (loads, invoices) and truck units must appear in the data.
 */
export function verify(answer: string, results: unknown[], today?: string, question = ""): { ok: boolean; unverified: string[] } {
  const k = known(results);
  const bad: string[] = [];
  const near = (set: Set<number>, c: Claim) => {
    const tol = Math.max(c.scale / 2, 0.005) + 1e-9;
    for (const n of set) if (Math.abs(n - c.value) <= tol) return true;
    return false;
  };
  for (const c of claims(dropAskedWindow(answer, question))) {
    const ok = c.kind === "money" ? near(k.money, c) : c.kind === "percent" ? near(k.plain, c) || near(k.money, c) : near(k.plain, c);
    if (!ok) bad.push(c.text);
  }
  for (const d of dateClaims(answer)) {
    const iso = d.y ? isoDay(d.y, d.m, d.d) : null;
    const hit = iso ? k.dates.has(iso) || iso === today
      : [...k.dates, today ?? ""].some((x) => x.slice(5) === `${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`);
    if (!hit) bad.push(d.text);
  }
  for (const r of answer.match(REF) ?? []) if (!k.text.includes(r.toLowerCase())) bad.push(r);
  for (const t of answer.matchAll(/\b(?:Truck|Unit)\s+#?(\d{2,5})\b/gi)) if (!k.plain.has(Number(t[1])) && !k.text.includes(t[1])) bad.push(t[0]);
  const said = quotes(answer);
  if (said.length) {
    const all = squash(k.text);
    // "…" inside a quote marks words left out: each part must be there
    for (const t of said) if (!t.split(/\.\.\.|…/).map(squash).every((p) => all.includes(p))) bad.push(`"${t.length > 60 ? `${t.slice(0, 57)}…` : t}"`);
  }
  return { ok: bad.length === 0, unverified: [...new Set(bad)] };
}
