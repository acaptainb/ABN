"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { anon } from "@/lib/db";
import { db, hashPassword, verifyPassword } from "@/lib/auth";
import { newSecret, verifyCode } from "@/lib/totp";

const back = (msg: string, err = false) => redirect(`/account?${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);

export async function changePassword(fd: FormData) {
  const current = String(fd.get("current") ?? ""), next = String(fd.get("next") ?? "");
  if (next.length < 10) back("Use a new password of at least 10 characters.", true);
  const ok = await db(async (q, u) => {
    const [row] = await anon<{ password_hash: string | null }>("select password_hash from app.find_login($1)", [u.email]);
    if (!verifyPassword(current, row?.password_hash ?? null)) return false;
    await q("select app.change_my_password($1)", [hashPassword(next)]);
    return true;
  });
  if (!ok) back("Your current password is wrong.", true);
  back("Password changed.");
}

export async function startTwoStep() {
  await db(async (q) => { await q("select app.set_my_totp($1, false)", [newSecret()]); });
  revalidatePath("/account");
  redirect("/account?setup=1");
}

export async function confirmTwoStep(fd: FormData) {
  const ok = await db(async (q) => {
    const [t] = await q<{ totp_secret: string | null }>("select totp_secret from app.my_totp()");
    if (!t?.totp_secret || !verifyCode(t.totp_secret, String(fd.get("code") ?? ""))) return false;
    await q("select app.set_my_totp($1, true)", [t.totp_secret]);
    return true;
  });
  if (!ok) redirect("/account?setup=1&error=" + encodeURIComponent("That code didn't match. Try the current code."));
  back("Two-step sign-in is on. You'll need your authenticator app each time you sign in.");
}

export async function stopTwoStep(fd: FormData) {
  const ok = await db(async (q) => {
    const [t] = await q<{ totp_secret: string | null; totp_enabled: boolean }>("select * from app.my_totp()");
    if (!t?.totp_enabled || !t.totp_secret || !verifyCode(t.totp_secret, String(fd.get("code") ?? ""))) return false;
    await q("select app.set_my_totp(null, false)");
    return true;
  });
  if (!ok) back("Enter the current code from your authenticator app to turn two-step off.", true);
  back("Two-step sign-in is off.");
}

export async function revokeDeviceSession(fd: FormData) {
  const sessionId = Number(fd.get("session_id") ?? 0);
  if (!Number.isInteger(sessionId) || sessionId <= 0) back("Invalid device session.", true);
  await db(async (q) => {
    await q("select app.revoke_session($1::bigint)", [sessionId]);
  });
  revalidatePath("/account");
  back("Device signed out.");
}

export async function revokeOtherDevices() {
  const count = await db(async (q, u) => {
    const [row] = await q<{ n: number }>("select app.revoke_other_sessions($1) as n", [u.sessionJti ?? null]);
    return row?.n ?? 0;
  });
  revalidatePath("/account");
  back(count > 0 ? `Signed out ${count} other device${count === 1 ? "" : "s"}.` : "No other active devices found.");
}
