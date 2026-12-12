import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getUser } from "@/lib/auth";
import { runPython } from "@/lib/python";

const SOURCES = new Set(["relay", "relay_invoice", "tcs", "mudflap", "bank", "eld", "loads_manual"]);
// Raw files stay outside git: <repo>/data/uploads (gitignored)
const UPLOADS = path.resolve(process.cwd(), "..", "data", "uploads");

export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !["admin", "bookkeeper"].includes(u.role)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const fd = await req.formData();
  const source = String(fd.get("source") ?? "");
  const mode = fd.get("mode") === "commit" ? "commit" : "preview";
  const file = fd.get("file");
  if (!SOURCES.has(source)) return NextResponse.json({ error: "Choose a source" }, { status: 400 });
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "Choose a file" }, { status: 400 });
  if (file.size > 25 * 1024 * 1024) return NextResponse.json({ error: "File is larger than 25 MB" }, { status: 400 });

  const buf = Buffer.from(await file.arrayBuffer());
  const sha = createHash("sha256").update(buf).digest("hex");
  const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80);
  await mkdir(UPLOADS, { recursive: true });
  const stored = path.join(UPLOADS, `${sha.slice(0, 16)}-${safe}`);
  await writeFile(stored, buf);

  const args = ["import", source, stored, "--filename", file.name, "--mode", mode];
  for (const k of ["account_id", "entity_id"]) {
    const v = fd.get(k);
    if (v) args.push(`--${k.replace("_", "-")}`, String(v));
  }
  const r = await runPython(args, u.id);
  if (!r.ok) return NextResponse.json({ error: r.error ?? "Import failed", detail: r.json }, { status: 422 });
  return NextResponse.json(r.json);
}
