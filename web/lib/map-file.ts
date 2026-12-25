import "server-only";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { etagMatches, fileEtag, parseRange } from "./map-range";

const DEFAULT_MAP = "/Volumes/ssd/apps-data/map/us.pmtiles";
const DEFAULT_ASSETS = "/Volumes/ssd/apps-data/map/assets";

const FONT_OK = /^Noto Sans (Regular|Medium|Italic|Devanagari Regular v1)$/;
const RANGE_OK = /^\d{1,5}-\d{1,5}$/;
const SPRITE_OK = /^(light|dark)(@2x)?\.(json|png)$/;

export function mapFilePath(): string {
  return process.env.ABN_MAP_FILE || DEFAULT_MAP;
}

export function mapAssetsDir(): string {
  return process.env.ABN_MAP_ASSETS || DEFAULT_ASSETS;
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** True when the SSD archive and local glyphs/sprites can be served. */
export async function localMapReady(): Promise<boolean> {
  const assets = mapAssetsDir();
  return (
    (await isFile(mapFilePath())) &&
    (await isFile(path.join(assets, "fonts", "Noto Sans Regular", "0-255.pbf"))) &&
    (await isFile(path.join(assets, "sprites", "v4", "dark.json"))) &&
    (await isFile(path.join(assets, "sprites", "v4", "light.json")))
  );
}

export function fontFile(fontstack: string, range: string): string | null {
  const name = decodeURIComponent(fontstack);
  const span = range.replace(/\.pbf$/i, "");
  if (!FONT_OK.test(name) || !RANGE_OK.test(span)) return null;
  return path.join(mapAssetsDir(), "fonts", name, `${span}.pbf`);
}

export function spriteFile(file: string): string | null {
  if (!SPRITE_OK.test(file)) return null;
  return path.join(mapAssetsDir(), "sprites", "v4", file);
}

type ServeOpts = { contentType: string; cacheControl: string };

/** Stream a byte range from disk. Never loads the whole file into memory. */
export async function serveRangedFile(req: Request, filePath: string, opts: ServeOpts): Promise<Response> {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return new Response("not found", { status: 404 });
  }
  if (!info.isFile()) return new Response("not found", { status: 404 });

  const size = info.size;
  const etag = fileEtag(size, info.mtimeMs);
  const headers = new Headers({
    "accept-ranges": "bytes",
    etag,
    "cache-control": opts.cacheControl,
    "content-type": opts.contentType,
    "x-content-type-options": "nosniff",
  });

  if (etagMatches(req.headers.get("if-none-match"), etag) && !req.headers.get("range")) {
    return new Response(null, { status: 304, headers });
  }

  const range = parseRange(req.headers.get("range"), size);
  if (range.kind === "unsatisfiable") {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }

  const start = range.kind === "partial" ? range.start : 0;
  const end = range.kind === "partial" ? range.end : Math.max(0, size - 1);
  const length = size === 0 ? 0 : end - start + 1;
  headers.set("content-length", String(length));
  if (range.kind === "partial") headers.set("content-range", `bytes ${start}-${end}/${size}`);

  const status = range.kind === "partial" ? 206 : 200;
  if (req.method === "HEAD" || size === 0) return new Response(null, { status, headers });

  const nodeStream = createReadStream(filePath, { start, end });
  const abort = () => nodeStream.destroy();
  req.signal.addEventListener("abort", abort, { once: true });
  nodeStream.on("close", () => req.signal.removeEventListener("abort", abort));
  return new Response(Readable.toWeb(nodeStream) as ReadableStream, { status, headers });
}
