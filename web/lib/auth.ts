import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { anon, withUser, type Q } from "./db";

export type Role = "admin" | "owner" | "bookkeeper" | "viewer";
export type SessionUser = { id: number; name: string; email: string; role: Role };

const COOKIE = "abn_session";
const MAX_AGE_S = 60 * 60 * 24 * 14;

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (32+ chars) in web/.env.local");
  return s;
}

// ── passwords (scrypt) ──
export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}
export function verifyPassword(pw: string, stored: string | null): boolean {
  if (!stored) return false;
  const [algo, saltB64, hashB64] = stored.split("$");
  if (algo !== "scrypt") return false;
  const expected = Buffer.from(hashB64, "base64");
  const got = scryptSync(pw, Buffer.from(saltB64, "base64"), expected.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(expected, got);
}

// ── signed session token: base64url(json).hmac ──
function sign(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}
function unsign(token: string | undefined): { uid: number; iat: number } | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(mac), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const p = JSON.parse(Buffer.from(body, "base64url").toString());
  if (Date.now() / 1000 - p.iat > MAX_AGE_S) return null;
  return p;
}

export async function startSession(uid: number) {
  (await cookies()).set(COOKIE, sign({ uid, iat: Math.floor(Date.now() / 1000) }), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_S,
  });
}
export async function endSession() {
  (await cookies()).delete(COOKIE);
}

export async function getUser(): Promise<SessionUser | null> {
  const p = unsign((await cookies()).get(COOKIE)?.value);
  if (!p) return null;
  const [u] = await anon<{ id: number; name: string; email: string; role: Role; active: boolean; sessions_revoked_at: Date | null }>(
    "select * from app.session_user_info($1)",
    [p.uid],
  );
  if (!u || !u.active) return null;
  if (u.sessions_revoked_at && u.sessions_revoked_at.getTime() / 1000 > p.iat) return null;
  return { id: u.id, name: u.name, email: u.email, role: u.role };
}

/** Use at the top of every page/action. Redirects to /login when signed out. */
export async function requireUser(...roles: Role[]): Promise<SessionUser> {
  const u = await getUser();
  if (!u) redirect("/login");
  if (roles.length && !roles.includes(u.role)) redirect("/?denied=1");
  return u;
}

/** Signed-in DB access in one call. */
export async function db<T>(fn: (q: Q, u: SessionUser) => Promise<T>, ...roles: Role[]): Promise<T> {
  const u = await requireUser(...roles);
  return withUser(u.id, (q) => fn(q, u));
}

export const can = {
  editMaster: (r: Role) => r === "admin",
  importData: (r: Role) => r === "admin" || r === "bookkeeper",
  categorize: (r: Role) => r === "admin" || r === "bookkeeper",
  seeSettlements: (r: Role) => r === "admin" || r === "owner",
  prepareSettlements: (r: Role) => r === "admin",
  approveSettlements: (r: Role) => r === "admin" || r === "owner",
  closeAlerts: (r: Role) => r === "admin" || r === "owner",
  seeAlerts: (r: Role) => r !== "viewer",
  setTargets: (r: Role) => r === "admin" || r === "owner",
};
