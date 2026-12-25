import { getUser } from "@/lib/auth";
import { mapFilePath, serveRangedFile } from "@/lib/map-file";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function serve(req: Request) {
  const u = await getUser();
  if (!u) return new Response("sign in", { status: 401 });
  return serveRangedFile(req, mapFilePath(), {
    contentType: "application/vnd.pmtiles",
    cacheControl: "private, max-age=86400, must-revalidate",
  });
}

export function GET(req: Request) {
  return serve(req);
}

export function HEAD(req: Request) {
  return serve(req);
}
