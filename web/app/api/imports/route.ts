import { NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getUser, has } from "@/lib/auth";
import { runPython } from "@/lib/python";

const SOURCES = new Set(["relay", "relay_invoice", "tcs", "mudflap", "toll", "bank", "eld", "loads_manual", "fleet_list"]);
// Raw files stay outside git: <repo>/data/uploads (gitignored)
const UPLOADS = path.resolve(process.cwd(), "..", "data", "uploads");
const MAX_FLEET_LIST_BYTES = 10 * 1024 * 1024;

function canLoadFleetList(u: NonNullable<Awaited<ReturnType<typeof getUser>>>): boolean {
  return has(u, "fleet.create", "fleet.edit") && has(u, "drivers.create", "drivers.edit") && has(u, "settlements.edit");
}

const EXAMPLE_LOADS_CSV = [
  "Load #,Broker,MC,Pickup Date,Delivery Date,Origin City,Origin State,Destination City,Destination State,Miles,Rate,Truck,Driver,Status",
  "BRK-10421,TQL Freight,MC-322572,2026-12-14,2026-12-16,Chicago,IL,Dallas,TX,968,2650.00,104,B. Akbarov,In Transit",
  "BRK-10422,CH Robinson,MC-128172,2026-12-15,2026-12-16,Dallas,TX,Atlanta,GA,782,2150.00,104,B. Akbarov,Assigned",
].join("\n") + "\n";

export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const tpl = req.nextUrl.searchParams.get("template");
  if (tpl === "fleet_list") {
    if (!canLoadFleetList(u)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
    const r = await runPython(["fleet-list-template"], u.id);
    const b64 = typeof r.json?.base64 === "string" ? r.json.base64 : null;
    if (!r.ok || !b64) return NextResponse.json({ error: r.error ?? "Could not build sheet" }, { status: 500 });
    return new NextResponse(Buffer.from(b64, "base64"), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": 'attachment; filename="abn-fleet-list.xlsx"',
      },
    });
  }
  if (!has(u, "imports.view", "imports.create")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  if (tpl === "loads") {
    return new NextResponse(EXAMPLE_LOADS_CSV, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="abn-example-loads.csv"',
      },
    });
  }
  return NextResponse.json({ error: "Unknown template" }, { status: 400 });
}

export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const fd = await req.formData();
  const source = String(fd.get("source") ?? "");
  const mode = fd.get("mode") === "commit" ? "commit" : "preview";
  const file = fd.get("file");
  if (!SOURCES.has(source)) return NextResponse.json({ error: "Choose a source" }, { status: 400 });
  const isFleet = source === "fleet_list";
  if (isFleet ? !canLoadFleetList(u) : !has(u, "imports.create")) {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "Choose a file" }, { status: 400 });
  if (isFleet && !file.name.toLowerCase().endsWith(".xlsx")) {
    return NextResponse.json({ error: "Only .xlsx Excel files are supported." }, { status: 400 });
  }
  const maxBytes = isFleet ? MAX_FLEET_LIST_BYTES : 25 * 1024 * 1024;
  if (file.size > maxBytes) {
    return NextResponse.json({ error: `File is larger than ${isFleet ? "10" : "25"} MB` }, { status: 400 });
  }

  const buf = Buffer.from(await file.arrayBuffer());
  const sha = createHash("sha256").update(buf).digest("hex");
  const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80);
  await mkdir(UPLOADS, { recursive: true });
  const stored = mode === "preview" || isFleet
    ? path.join(UPLOADS, `${mode}-${randomUUID()}-${safe}`)
    : path.join(UPLOADS, `${sha.slice(0, 16)}-${safe}`);
  await writeFile(stored, buf);

  const args = ["import", source, stored, "--filename", file.name, "--mode", mode];
  for (const k of ["account_id", "entity_id"]) {
    const v = fd.get(k);
    if (v) args.push(`--${k.replace("_", "-")}`, String(v));
  }
  let ok = false;
  try {
    const r = await runPython(args, u.id);
    ok = r.ok;
    if (!r.ok) return NextResponse.json({ error: r.error ?? "Import failed", detail: r.json }, { status: 422 });
    return NextResponse.json(r.json);
  } finally {
    if (mode === "preview" || isFleet || !ok) await unlink(stored).catch(() => {});
  }
}
