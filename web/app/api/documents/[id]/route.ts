import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";

// Serves a document only if the signed-in user may see it (row-level security decides).
export async function GET(req: NextRequest, ctx: RouteContext<"/api/documents/[id]">) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  const { id } = await ctx.params;
  if (!/^\d{1,15}$/.test(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const docId = Number(id);
  const [doc] = await withUser(u.id, (q) =>
    q<{ stored_path: string; mime: string; file_name: string }>("select stored_path, mime, file_name from documents where id = $1", [docId]));
  if (!doc) return NextResponse.json({ error: "not found" }, { status: 404 });
  let body: Buffer;
  try {
    body = await readFile(doc.stored_path);
  } catch {
    return NextResponse.json({ error: "file missing" }, { status: 404 });
  }
  const inline = req.nextUrl.searchParams.get("download") !== "1" && /^(application\/pdf|image\/(png|jpe?g|webp|gif|heic|heif))$/.test(doc.mime);
  await withUser(u.id, (q) =>
    q("select app.log_export($1, $2::bigint, $3::jsonb)", [
      inline ? "view_document" : "download_document",
      docId,
      JSON.stringify({ file_name: doc.file_name, mime: doc.mime }),
    ]),
  ).catch(() => {});
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "content-type": doc.mime,
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${doc.file_name.replace(/[^\w.\- ]/g, "_")}"`,
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
