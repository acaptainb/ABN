import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { anon, withUser, type Q } from "./db";

/** Permission strings like "fleet.view" or "settlements.approve" (see permission_catalog). */
export type Perm = `${string}.${"view" | "create" | "edit" | "approve" | "manage"}`;
export type SessionUser = {
  id: number; name: string; email: string;
  orgId: number; orgName: string;
  roleKey: string; roleName: string; isOwner: boolean;
  perms: string[]; personId: number | null;
  sessionJti?: string;
};

// The DEMO server uses its own cookie so it never shares a sign-in with the real app on the same host.
const COOKIE = process.env.ABN_DEMO === "1" ? "abn_demo_session" : "abn_session";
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

// ── signed tokens: base64url(json).hmac ──
export function sign(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}
export function unsign(token: string | undefined, maxAgeS = MAX_AGE_S): { uid: number; iat: number; [k: string]: unknown } | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(mac), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const p = JSON.parse(Buffer.from(body, "base64url").toString());
  if (Date.now() / 1000 - p.iat > maxAgeS) return null;
  return p;
}

export async function startSession(uid: number) {
  const jti = randomBytes(16).toString("hex");
  const iatMs = Date.now();
  const iat = Math.floor(iatMs / 1000);
  let ua = "";
  let ip = "local";
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    ua = h.get("user-agent") ?? "";
    ip = h.get("cf-connecting-ip") ?? h.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  } catch {
    // non-request context
  }
  await anon(
    "select app.create_session($1, $2, $3, $4, to_timestamp($5))",
    [uid, jti, ua, ip, iat + MAX_AGE_S],
  ).catch(() => {});
  (await cookies()).set(COOKIE, sign({ uid, iat, iatMs, jti }), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_S,
  });
}
/** After a correct password, when two-step login is on: remember who is half signed in for 5 minutes. */
const PENDING = "abn_2fa";
export async function startPending2fa(uid: number) {
  (await cookies()).set(PENDING, sign({ uid, iat: Math.floor(Date.now() / 1000), step: "2fa" }), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 300,
  });
}
export async function readPending2fa(): Promise<number | null> {
  const p = unsign((await cookies()).get(PENDING)?.value, 300);
  return p && p.step === "2fa" ? p.uid : null;
}
export async function clearPending2fa() {
  (await cookies()).delete(PENDING);
}

/** The visitor's address (Cloudflare Tunnel sets cf-connecting-ip), used for sign-in limits. */
export async function clientIp(): Promise<string> {
  const { headers } = await import("next/headers");
  const h = await headers();
  return h.get("cf-connecting-ip") ?? h.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
}

export async function endSession() {
  const c = await cookies();
  const p = unsign(c.get(COOKIE)?.value);
  if (p?.jti) {
    await anon("select app.revoke_session_jti($1, $2)", [p.uid, String(p.jti)]).catch(() => {});
  }
  c.delete(COOKIE);
}

export async function getUser(): Promise<SessionUser | null> {
  const p = unsign((await cookies()).get(COOKIE)?.value);
  if (!p || p.step) return null;
  const jti = typeof p.jti === "string" && p.jti ? p.jti : undefined;
  const [[u], sessionValid] = await Promise.all([
    anon<{
      id: number; name: string; email: string; active: boolean; sessions_revoked_at: Date | null;
      org_id: number; org_name: string; org_active: boolean; role_key: string; role_name: string; is_owner: boolean; perms: string[]; person_id: number | null;
    }>("select * from app.session_user_info($1)", [p.uid]),
    jti
      ? anon<{ ok: boolean }>("select app.check_session($1, $2) as ok", [p.uid, jti])
          .then((r) => Boolean(r[0]?.ok))
          .catch((e) => {
            if ((e as { code?: string })?.code === "42883") return true;
            throw e;
          })
      : Promise.resolve(true),
  ]);
  if (!u || !u.active || !u.org_active || !sessionValid) return null;
  const issuedMs = typeof p.iatMs === "number" ? p.iatMs : p.iat * 1000;
  if (u.sessions_revoked_at && u.sessions_revoked_at.getTime() > issuedMs) return null;
  return {
    id: u.id, name: u.name, email: u.email, orgId: u.org_id, orgName: u.org_name,
    roleKey: u.role_key, roleName: u.role_name, isOwner: u.is_owner, perms: u.perms ?? [], personId: u.person_id,
    sessionJti: jti,
  };
}

/** True when the user holds any of the given permissions. */
export function has(u: SessionUser, ...perms: Perm[]): boolean {
  return u.isOwner || perms.some((p) => u.perms.includes(p));
}

/** Where a user lands after sign-in: drivers get their portal, everyone else the dashboard. */
export function homeFor(u: SessionUser): string {
  if (has(u, "dashboard.view")) return "/";
  if (has(u, "portal.view")) return "/portal";
  if (has(u, "dispatch.view")) return "/trucks";
  if (has(u, "finance.view")) return "/expenses";
  return "/account";
}

/** Rethrow Next.js internal navigation errors (redirect / notFound) inside server action catch blocks. */
export function rethrowNext(e: unknown): void {
  if (typeof e === "object" && e !== null && "digest" in e && typeof (e as { digest?: unknown }).digest === "string" && ((e as { digest: string }).digest).startsWith("NEXT_")) {
    throw e;
  }
}

/** Use at the top of every page/action. Redirects to /login when signed out, home when not allowed. */
export async function requireUser(...perms: Perm[]): Promise<SessionUser> {
  const u = await getUser();
  if (!u) redirect("/login");
  if (perms.length && !has(u, ...perms)) redirect(`${homeFor(u)}?denied=1`);
  return u;
}

/** Signed-in DB access in one call. Any one of `perms` is enough; the database checks again. */
export async function db<T>(fn: (q: Q, u: SessionUser) => Promise<T>, ...perms: Perm[]): Promise<T> {
  const u = await requireUser(...perms);
  return withUser(u.id, (q) => fn(q, u));
}

