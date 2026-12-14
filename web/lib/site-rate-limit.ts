const BUCKET = new Map<string, number[]>();

/** Simple per-IP sliding window limit (10 submissions per 10 minutes) for public website forms. */
export function siteRateLimited(ip: string, key = "site"): boolean {
  const k = `${key}:${ip}`;
  const now = Date.now();
  const recent = (BUCKET.get(k) ?? []).filter((t) => now - t < 10 * 60 * 1000);
  if (recent.length >= 10) return true;
  recent.push(now);
  BUCKET.set(k, recent);
  if (BUCKET.size > 500) {
    for (const [bKey, ts] of BUCKET) {
      if (ts.every((t) => now - t >= 10 * 60 * 1000)) BUCKET.delete(bKey);
    }
  }
  return false;
}
