import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";

/** A photo, file or voice note from the group chat. Row-level security decides who may see the message. */
export async function GET(_: NextRequest, ctx: RouteContext<"/api/telegram/media/[id]">) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  const { id } = await ctx.params;
  if (!/^\d{1,15}$/.test(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const [m] = await withUser(u.id, (q) => q<{ stored_path: string; mime: string | null; file_name: string | null; media: string }>("select stored_path, mime, file_name, media from telegram_messages where id = $1 and stored_path is not null", [id]));
  const body = m && (await readFile(m.stored_path).catch(() => null));
  if (!body) return NextResponse.json({ error: "not found" }, { status: 404 });
  // only harmless types open in the page; anything else a driver sent (html, svg…) is a download
  const inline = /^(image\/(jpeg|png|webp|gif)|application\/pdf|audio\/(ogg|mpeg|mp4|x-m4a|aac))$/.test(m.mime ?? "");
  return new NextResponse(body, {
    headers: {
      "content-type": inline ? m.mime! : "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${(m.file_name ?? `telegram-${id}`).replace(/[^\w.\- ]/g, "_")}"`,
    },
  });
}
