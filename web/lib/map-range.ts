/** HTTP Range parsing and the local-vs-OpenFreeMap choice. No filesystem access. */

export type RangeResult =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

/** Parse a single `Range: bytes=` header. Invalid headers are ignored (full body), per RFC 9110. */
export function parseRange(header: string | null | undefined, size: number): RangeResult {
  if (!header) return { kind: "full" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return { kind: "full" };
  const startRaw = m[1];
  const endRaw = m[2];
  if (startRaw === "" && endRaw === "") return { kind: "full" };

  if (startRaw === "") {
    const suffix = Number(endRaw);
    if (!Number.isInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
    if (size === 0) return { kind: "unsatisfiable" };
    const start = Math.max(0, size - suffix);
    return { kind: "partial", start, end: size - 1 };
  }

  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0) return { kind: "full" };
  if (start >= size) return { kind: "unsatisfiable" };
  let end = endRaw === "" ? size - 1 : Number(endRaw);
  if (!Number.isInteger(end) || end < start) return { kind: "unsatisfiable" };
  if (end >= size) end = size - 1;
  return { kind: "partial", start, end };
}

export function fileEtag(size: number, mtimeMs: number): string {
  return `"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

export function etagMatches(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((part) => {
    const v = part.trim();
    return v === "*" || v === etag;
  });
}

/** Use the SSD map only when the archive and the local glyphs/sprites are both present. */
export function chooseBasemap(localReady: boolean): "local" | "openfreemap" {
  return localReady ? "local" : "openfreemap";
}
