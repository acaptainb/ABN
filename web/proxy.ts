import { NextRequest, NextResponse } from "next/server";

// Optimistic check only (cookie present). Every page and action verifies the
// signed session again on the server, and the database enforces roles.
const PUBLIC = ["/login", "/setup", "/link"];

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const hasSession = Boolean(req.cookies.get("abn_session")?.value);
  if (!hasSession && !PUBLIC.some((p) => path.startsWith(p))) {
    return NextResponse.redirect(new URL("/login", req.nextUrl));
  }
  return NextResponse.next();
}

export const config = {
  // API routes authenticate themselves (the GPS feed uses a token, not a cookie)
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
