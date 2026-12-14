import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { ALLOWED_MIME, DOC_TYPES } from "@/lib/documents";
import { runPython } from "@/lib/python";

// Files live on the home server, outside git: <repo>/data/documents/<org>/<sha>.<ext>
const ROOT = path.resolve(process.cwd(), "..", "data", "documents");
const MAX = 25 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "documents.create", "documents.edit")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const fd = await req.formData();
  const back = String(fd.get("back") ?? "/documents");
  const safeBack = /^\/(?![/\\])[\x21-\x7e]*$/.test(back) ? back : "/documents";
  // relative on purpose: behind a tunnel, or opened as 127.0.0.1, req.url names a host ("localhost") the browser can't use
  const go = (add: string) => new NextResponse(null, { status: 303, headers: { location: `${safeBack}${safeBack.includes("?") ? "&" : "?"}${add}` } });
  const fail = (msg: string) => go(`docerror=${encodeURIComponent(msg)}`);

  const files = fd.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return fail("Choose a file to upload.");
  const combo = String(fd.get("doc_type_combo") ?? "");
  const category = combo ? combo.split(":")[0] : String(fd.get("category") ?? "");
  const docType = combo ? combo.split(":")[1] : String(fd.get("doc_type") ?? "other");
  if (!DOC_TYPES[category] || !DOC_TYPES[category].some((t) => t.value === docType)) return fail("Choose a category and document type.");
  if (files.length > 1 && String(fd.get("replaces_id") ?? "").trim()) return fail("A new version is one file. Choose only one.");
  const num = (k: string) => {
    const raw = String(fd.get(k) ?? "").trim();
    if (!raw) return null;
    if (!/^\d{1,15}$/.test(raw)) throw new Error(`Invalid ${k.replace("_id", "")} ID.`);
    return Number(raw);
  };
  const dateOrNull = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(String(fd.get(k) ?? "")) ? String(fd.get(k)) : null);

  let truckId: number | null, personId: number | null, loadId: number | null, entityId: number | null, customerId: number | null;
  try {
    truckId = num("truck_id");
    personId = num("person_id");
    loadId = num("load_id");
    entityId = num("entity_id");
    customerId = num("customer_id");
  } catch (e) {
    return fail((e as Error).message);
  }

  const createdFiles: string[] = [];
  try {
    await withUser(u.id, async (q) => {
      for (const f of files) {
        if (f.size > MAX) throw new Error(`${f.name} is larger than 25 MB.`);
        const mime = f.type || "application/octet-stream";
        if (!ALLOWED_MIME.test(mime)) throw new Error(`${f.name}: only PDF, images, Word/Excel, text and CSV files.`);
        const buf = Buffer.from(await f.arrayBuffer());
        const sha = createHash("sha256").update(buf).digest("hex");
        const ext = (path.extname(f.name).toLowerCase().match(/^\.[a-z0-9]{1,5}$/)?.[0]) ?? "";
        const dir = path.join(ROOT, String(u.orgId), sha.slice(0, 2));
        await mkdir(dir, { recursive: true });
        const stored = path.join(dir, sha + ext);
        try {
          await writeFile(stored, buf, { flag: "wx" });
          createdFiles.push(stored);
        } catch (err) {
          if ((err as { code?: string }).code !== "EEXIST") throw err;
        }
        const title = String(fd.get("title") ?? "").trim() || f.name.replace(/\.[^.]+$/, "");
        await q(
          `insert into documents (category, doc_type, title, file_name, mime, size_bytes, sha256, stored_path,
                                  truck_id, person_id, load_id, entity_id, customer_id, issued_on, expires_on, notes, accident_id, inspection_id, replaces_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [category, docType, files.length > 1 ? f.name.replace(/\.[^.]+$/, "") : title, f.name.slice(-200), mime, f.size, sha, stored,
           truckId, personId, loadId, entityId, customerId,
           dateOrNull("issued_on"), dateOrNull("expires_on"), String(fd.get("notes") ?? "").trim() || null, num("accident_id"), num("inspection_id"), num("replaces_id")]);
        if (loadId && has(u, "dispatch.view", "dispatch.create", "dispatch.edit")) {
          await q("insert into load_events (load_id, kind, body) values ($1, 'document', $2)", [loadId, `Document added: ${f.name}`]);
        }
      }
    });
  } catch (e) {
    await Promise.all(createdFiles.map((p) => unlink(p).catch(() => {})));
    if ((e as { constraint?: string }).constraint === "documents_one_successor") return fail("That paper was already replaced. Reload the page.");
    return fail((e as Error).message.split("\n")[0]);
  }
  // pull searchable text out of new PDFs in the background (no waiting)
  void runPython(["doctext"], u.id).catch(() => {});
  return go(`docsaved=${files.length}`);
}
