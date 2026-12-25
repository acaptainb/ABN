import { getUser } from "@/lib/auth";
import { serveRangedFile, spriteFile } from "@/lib/map-file";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function serve(req: Request, ctx: RouteContext<"/api/map/sprites/[file]">) {
  const u = await getUser();
  if (!u) return new Response("sign in", { status: 401 });
  const { file } = await ctx.params;
  const stored = spriteFile(file);
  if (!stored) return new Response("not found", { status: 404 });
  const type = file.endsWith(".json") ? "application/json" : "image/png";
  return serveRangedFile(req, stored, {
    contentType: type,
    cacheControl: "private, max-age=604800, immutable",
  });
}

export function GET(req: Request, ctx: RouteContext<"/api/map/sprites/[file]">) {
  return serve(req, ctx);
}

export function HEAD(req: Request, ctx: RouteContext<"/api/map/sprites/[file]">) {
  return serve(req, ctx);
}
