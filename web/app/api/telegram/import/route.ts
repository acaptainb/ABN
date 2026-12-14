import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import { getUser, has } from "@/lib/auth";
import { runPython } from "@/lib/python";

// Outside git. Uploads land here under a random name; a big export can also be copied here by hand.
const ROOT = path.resolve(process.cwd(), "..", "data", "telegram-import");
const MAX = 4 * 1024 ** 3;

class TooLarge extends Error {}

/**
 * POST ?name=export.zip with the file as body → saves it and shows what is inside
 * POST ?source=<name>                        → shows what is inside (an upload, or a folder put into data/telegram-import)
 * POST ?source=<name>&mode=commit            → loads it; loading twice adds nothing twice
 */
export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "settings.edit")) return NextResponse.json({ error: "Only someone who may change the company settings can load a chat." }, { status: 403 });
  // a form on another website can send a POST with this cookie, but not from this origin
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const p = req.nextUrl.searchParams, name = p.get("name"), commit = p.get("mode") === "commit";
  await mkdir(ROOT, { recursive: true });
  let source = p.get("source") ?? "";
  if (name) {
    const ext = path.extname(name).toLowerCase();
    if (![".zip", ".json"].includes(ext) || !req.body) return NextResponse.json({ error: "Choose a .zip or .json file." }, { status: 400 });
    source = `upload-${u.orgId}-${randomBytes(8).toString("hex")}${ext}`;
    let size = 0;
    const limit = new Transform({ transform(chunk, _, next) { size += chunk.length; next(size > MAX ? new TooLarge() : null, chunk); } });
    try {
      await pipeline(Readable.fromWeb(req.body as unknown as WebStream), limit, createWriteStream(path.join(ROOT, source), { flags: "wx" }));
    } catch (e) {
      await rm(path.join(ROOT, source), { force: true });
      return NextResponse.json({ error: e instanceof TooLarge ? "Larger than 4 GB. Export without videos, or copy the folder into data/telegram-import." : "The upload was interrupted. Try again." }, { status: 400 });
    }
  }
  // one name inside the folder, nothing else; another company's upload isn't reachable
  const entries = await readdir(ROOT);
  if (!entries.includes(source) || (source.startsWith("upload-") && !source.startsWith(`upload-${u.orgId}-`))) return NextResponse.json({ error: "That export isn't there any more. Choose the file again." }, { status: 404 });
  const full = path.join(ROOT, source), uploaded = source.startsWith("upload-");
  const r = await runPython(["telegram-import", full, "--mode", commit ? "commit" : "preview"], u.id, 30 * 60_000);
  if (uploaded && (commit ? r.ok : !r.ok)) await rm(full, { force: true });                  // loaded (the files are copied), or not an export
  await rm(full.replace(/\.zip$/i, ".open"), { recursive: true, force: true }).catch(() => {});
  if (!r.ok) return NextResponse.json({ error: r.json?.error ? String(r.json.error) : "Reading the export failed. Is it a Telegram Desktop export in JSON format?" }, { status: 422 });
  return NextResponse.json({ source, ...r.json });
}
