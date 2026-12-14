import { NextRequest, NextResponse } from "next/server";

// Optimistic check only (cookie present). Every page and action verifies the
// signed session again on the server, and the database enforces roles.
const PUBLIC = ["/login", "/setup", "/link", "/track", "/site", "/customer"];

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const hasSession = Boolean(req.cookies.get(process.env.ABN_DEMO === "1" ? "abn_demo_session" : "abn_session")?.value);
  if (!hasSession && !PUBLIC.some((p) => path.startsWith(p))) {
    return NextResponse.redirect(new URL("/login", req.nextUrl));
  }
  // pass the current path so server components can build "come back here" links
  const headers = new Headers(req.headers);
  headers.set("x-abn-path", path + req.nextUrl.search);
  const res = NextResponse.next({ request: { headers } });
  if (path.startsWith("/track") || path.startsWith("/customer")) {
    res.headers.set("Referrer-Policy", "no-referrer");
    res.headers.set("Cache-Control", "private, no-store");
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return res;
}

export const config = {
  // API routes authenticate themselves (the GPS feed uses a token, not a cookie)
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
