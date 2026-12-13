import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { runPython } from "@/lib/python";

// Driver uploads from the phone (BOL, POD, lumper, scale ticket, receipt). The database only
// accepts them for the driver's own loads (row-level security on documents).
const ROOT = path.resolve(process.cwd(), "..", "data", "documents");
const TYPES = new Set(["bol", "pod", "lumper", "scale", "receipt", "other"]);
const MAX = 25 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "portal.view") || !u.personId) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const fd = await req.formData();
  const loadId = Number(fd.get("load_id"));
  const docType = String(fd.get("doc_type") ?? "other");
  const files = fd.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  if (!loadId || !TYPES.has(docType) || !files.length) {
    return NextResponse.json({ error: "Choose the load, the paper type and a photo." }, { status: 400 });
  }
  try {
    await withUser(u.id, async (q) => {
      for (const f of files) {
        if (f.size > MAX) throw new Error("That file is larger than 25 MB.");
        const mime = f.type || "application/octet-stream";
        if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) throw new Error("Send a photo or a PDF.");
        const buf = Buffer.from(await f.arrayBuffer());
        const sha = createHash("sha256").update(buf).digest("hex");
        const ext =
          mime === "application/pdf"
            ? ".pdf"
            : mime === "image/png"
              ? ".png"
              : mime === "image/webp"
                ? ".webp"
                : mime.includes("hei")
                  ? ".heic"
                  : ".jpg";
        const dir = path.join(ROOT, String(u.orgId), sha.slice(0, 2));
        await mkdir(dir, { recursive: true });
        const stored = path.join(dir, sha + ext);
        await writeFile(stored, buf);
        await q(
          `insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path, load_id, person_id, source)
           values ('load', $1, $2, $3, $4, $5, $6, $7, $8, $9, 'driver')`,
          [docType, `${docType.toUpperCase()} from driver`, f.name.slice(-200) || `photo${ext}`, mime, f.size, sha, stored, loadId, u.personId],
        );
      }
    });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json(
      { error: /row-level security/i.test(msg) ? "That load isn't one of yours." : msg.split("\n")[0] },
      { status: 400 },
    );
  }
  // Extract text & schedule background chunk/OCR processing without blocking the phone upload response
  void runPython(["doctext"], u.id).catch(() => {});
  return NextResponse.json({ ok: true, count: files.length });
}
