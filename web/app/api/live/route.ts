import { NextRequest } from "next/server";
import { getUser } from "@/lib/auth";
import { subscribe } from "@/lib/live";

export const dynamic = "force-dynamic";

/** Server-sent events: topic names only ("loads", "gps", "notifications"…), never data. */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u) return new Response("Sign in first", { status: 401 });
  const enc = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream({
    start(ctl) {
      const write = (s: string) => { try { ctl.enqueue(enc.encode(s)); } catch { stop(); } };
      write("retry: 5000\n\n");
      const off = subscribe(u.orgId, u.id, (topic) => write(`event: change\ndata: ${topic}\n\n`));
      const ping = setInterval(() => write(": ping\n\n"), 25_000);
      stop = () => { off(); clearInterval(ping); try { ctl.close(); } catch { /* already closed */ } };
      req.signal.addEventListener("abort", () => stop());
    },
    cancel() { stop(); },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
