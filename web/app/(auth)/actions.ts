"use server";
import { redirect } from "next/navigation";
import { anon } from "@/lib/db";
import { clearPending2fa, clientIp, endSession, getUser, hashPassword, homeFor, readPending2fa, startPending2fa, startSession, verifyPassword } from "@/lib/auth";
import { verifyCode } from "@/lib/totp";
import { hashToken } from "@/lib/tokens";

export type FormState = { error?: string } | undefined;

export async function login(_: FormState, fd: FormData): Promise<FormState> {
  const email = String(fd.get("email") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  const ip = await clientIp();
  const [{ blocked }] = await anon<{ blocked: boolean }>("select app.login_blocked($1, $2) blocked", [email, ip]);
  if (blocked) return { error: "Too many failed attempts. Wait 15 minutes, or ask your administrator for a reset link." };
  const [u] = await anon<{ id: number; password_hash: string | null; active: boolean; org_active: boolean; totp_enabled: boolean }>(
    "select * from app.find_login($1)",
    [email],
  );
  const ok = Boolean(u && u.active && u.org_active && verifyPassword(password, u.password_hash));
  await anon("select app.record_login($1, $2, $3)", [email, ip, ok]);
  if (!ok || !u) return { error: "Email or password is wrong." };
  if (u.totp_enabled) {
    await startPending2fa(u.id);
    redirect("/login/verify");
  }
  await anon("select app.mark_sign_in($1)", [u.id]);
  await startSession(u.id);
  const me = await getUser();
  redirect(me ? homeFor(me) : "/");
}

export async function setupAdmin(_: FormState, fd: FormData): Promise<FormState> {
  const company = String(fd.get("company") ?? "").trim();
  const name = String(fd.get("name") ?? "").trim();
  const email = String(fd.get("email") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  if (!company || !name || !email) return { error: "Company, name and email are required." };
  if (password.length < 10) return { error: "Use a password of at least 10 characters." };
  try {
    const [r] = await anon<{ id: number }>("select app.bootstrap_admin($1,$2,$3,$4) as id", [company, name, email, hashPassword(password)]);
    await startSession(r.id);
  } catch {
    return { error: "Setup is already done. Sign in instead." };
  }
  redirect("/admin/companies");
}

export async function logout() {
  await endSession();
  redirect("/login");
}

export async function verify2fa(_: FormState, fd: FormData): Promise<FormState> {
  const uid = await readPending2fa();
  if (!uid) redirect("/login");
  const ip = await clientIp();
  const [info] = await anon<{ email: string }>("select email from app.session_user_info($1)", [uid]);
  if (!info) {
    await clearPending2fa();
    redirect("/login");
  }
  const [{ blocked }] = await anon<{ blocked: boolean }>("select app.login_blocked($1, $2) blocked", [info.email, ip]);
  if (blocked) return { error: "Too many failed attempts. Wait 15 minutes." };
  const [u] = await anon<{ totp_secret: string | null; totp_enabled: boolean }>("select totp_secret, totp_enabled from app.find_login($1)", [info.email]);
  const ok = Boolean(u?.totp_enabled && u.totp_secret && verifyCode(u.totp_secret, String(fd.get("code") ?? "")));
  await anon("select app.record_login($1, $2, $3)", [info.email, ip, ok]);
  if (!ok) return { error: "That code didn't match. Use the current 6-digit code from your authenticator app." };
  await clearPending2fa();
  await anon("select app.mark_sign_in($1)", [uid]);
  await startSession(uid);
  const me = await getUser();
  redirect(me ? homeFor(me) : "/");
}

/** Invite or reset link: set a password, then sign in. */
export async function setPasswordFromLink(token: string, _: FormState, fd: FormData): Promise<FormState> {
  const pw = String(fd.get("password") ?? "");
  if (pw.length < 10) return { error: "Use a password of at least 10 characters." };
  if (pw !== String(fd.get("password2") ?? "")) return { error: "The two passwords don't match." };
  try {
    await anon("select app.use_token($1, $2)", [hashToken(token), hashPassword(pw)]);
  } catch {
    return { error: "This link is no longer valid. Ask your administrator for a new one." };
  }
  redirect("/login?ready=1");
}
