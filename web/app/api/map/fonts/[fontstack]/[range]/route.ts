import { getUser } from "@/lib/auth";
import { fontFile, serveRangedFile } from "@/lib/map-file";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function serve(req: Request, ctx: RouteContext<"/api/map/fonts/[fontstack]/[range]">) {
  const u = await getUser();
  if (!u) return new Response("sign in", { status: 401 });
  const { fontstack, range } = await ctx.params;
  const file = fontFile(fontstack, range);
  if (!file) return new Response("not found", { status: 404 });
  return serveRangedFile(req, file, {
    contentType: "application/x-protobuf",
    cacheControl: "private, max-age=604800, immutable",
  });
}

export function GET(req: Request, ctx: RouteContext<"/api/map/fonts/[fontstack]/[range]">) {
  return serve(req, ctx);
}

export function HEAD(req: Request, ctx: RouteContext<"/api/map/fonts/[fontstack]/[range]">) {
  return serve(req, ctx);
}
